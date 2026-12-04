import {
  createDecisionsApiModel, createGeminiDecisionsModel, createKernel, defineAgent, interactionId, threadId, turnId,
  type AgentDefinition, type CapabilityDecisionModel, type KernelEvent, type TurnResult,
} from "intention-kernel";
import pg from "pg";

import type { AppConfig } from "./config.js";
import { commerceAgent } from "./domains/commerce/agent.js";
import { PostgresShowcaseRepository } from "./domains/ports.js";
import { supportAgent } from "./domains/support/agent.js";
import { travelAgent } from "./domains/travel/agent.js";
import { GeminiModelGateway } from "./kernel/geminiModelGateway.js";
import { OpenRouterModelGateway } from "./kernel/openRouterModelGateway.js";
import { PostgresDurability, type RoutingMode } from "./kernel/postgresDurability.js";
import { PostgresEventSink } from "./kernel/postgresEventSink.js";
import { createMediaCapability } from "./media/capability.js";
import { MediaStore, type MediaAttachment } from "./media/store.js";

export const DOMAINS = ["commerce", "travel", "support"] as const;
export type Domain = (typeof DOMAINS)[number];
export type { RoutingMode };

export interface SessionRecord {
  readonly id: string;
  readonly domain: Domain;
  readonly threadId: string;
}

export interface TraceRecord {
  readonly turnId: string;
  readonly sequence: number;
  readonly event: unknown;
  readonly occurredAt: string;
}

export interface JourneyTurn {
  readonly turnId: string;
  readonly committedAt: string;
  readonly message: string;
  readonly strategy?: RoutingMode;
  readonly attachments?: readonly MediaAttachment[];
  readonly result: TurnResult;
  readonly events: readonly KernelEvent[];
}

export interface AgentManifestView {
  readonly id: string;
  readonly version: number;
  readonly identity: string;
  readonly capabilities: readonly Readonly<{
    id: string;
    version: number;
    description: string;
    effect: "none" | "read" | "write";
    confirmation: "none" | "required" | "capability";
    requires: readonly Readonly<{ type: string; version: number; description: string }>[];
    provides: readonly Readonly<{ type: string; version: number }>[];
    invalidates: readonly Readonly<{ type: string; version: number }>[];
    integration: Readonly<{ port: string | null; adapter: string }>;
    guidance: Readonly<{ whenToUse: readonly string[]; whenNotToUse: readonly string[]; examples: readonly string[] }> | null;
  }>[];
}

export interface JourneyView {
  readonly session: SessionRecord;
  readonly agent: AgentManifestView;
  readonly runtime: Readonly<{
    model: string;
    modelAdapter: "GeminiModelGateway" | "OpenRouterModelGateway";
    durabilityAdapter: "PostgresDurability";
    eventAdapter: "PostgresEventSink";
    domainPort: "ShowcaseRepository";
  }>;
  readonly turns: readonly JourneyTurn[];
}

export interface ShowcaseRuntime {
  readonly pool: pg.Pool;
  readonly media: MediaStore;
  createSession(domain: Domain): Promise<SessionRecord>;
  getSession(id: string): Promise<SessionRecord | null>;
  runMessage(session: SessionRecord, request: {
    readonly turnId: string; readonly text: string; readonly strategy?: RoutingMode;
    readonly selection?: { readonly interactionId: string; readonly optionId: string };
    readonly attachmentIds?: readonly string[];
  }): Promise<TurnResult>;
  getTrace(session: SessionRecord): Promise<readonly TraceRecord[]>;
  getJourney(session: SessionRecord): Promise<JourneyView>;
  close(): Promise<void>;
}

/** Each domain uses the same manifest and durable thread for both routing strategies. */
export async function createShowcaseRuntime(config: AppConfig): Promise<ShowcaseRuntime> {
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  await pool.query("SELECT 1");
  const repository = new PostgresShowcaseRepository(pool);
  const media = new MediaStore(pool);
  const apiKey = config.modelProvider === "gemini" ? config.geminiApiKey : config.openRouterApiKey;
  const options = { apiKey, defaultModel: config.chatModel, timeoutMs: 60_000 };
  const modelGateway = config.modelProvider === "gemini" ? new GeminiModelGateway(options) : new OpenRouterModelGateway(options);
  const models: CapabilityDecisionModel[] = [];
  if (config.modelProvider === "gemini") models.push(createGeminiDecisionsModel({ apiKey: config.geminiApiKey, timeoutMs: 3_000 }));
  if (config.openRouterApiKey) models.push(createDecisionsApiModel({
    endpoint: "https://openrouter.ai/api/alpha/decisions", model: config.openRouterDecisionModel,
    apiKey: config.openRouterApiKey, timeoutMs: 3_000,
  }));
  const durability = new PostgresDurability(pool);
  const shared = {
    modelGateway, durability,
    eventSink: new PostgresEventSink(pool, () => durability.requestedStrategy),
    ports: { repository },
    limits: { turnTimeoutMs: 180_000, maxSteps: 12, recentMessageLimit: 30 },
    redact: redactEventData,
  };
  const traditional = createKernel(shared);
  const decision = createKernel({ ...shared, capabilitySelection: { mode: "decision", models } });
  const inspect = createMediaCapability({ store: media, apiKey, model: config.chatModel, provider: config.modelProvider });
  const original = { commerce: commerceAgent, travel: travelAgent, support: supportAgent };
  const agents = new Map(await Promise.all(DOMAINS.map(async domain => {
    const base = original[domain];
    const definition = defineAgent({ ...base, capabilities: [...base.capabilities, inspect] });
    const [traditionalAgent, decisionAgent] = await Promise.all([traditional.compile(definition), decision.compile(definition)]);
    return [domain, { definition, traditional: traditionalAgent, decision: decisionAgent }] as const;
  })));

  return {
    pool, media,
    async createSession(domain) {
      const id = crypto.randomUUID();
      const technicalThreadId = `${domain}:${id}`;
      await pool.query("INSERT INTO showcase_sessions(id, domain, thread_id) VALUES ($1, $2, $3)", [id, domain, technicalThreadId]);
      return { id, domain, threadId: technicalThreadId };
    },
    async getSession(id) {
      const result = await pool.query("SELECT id::text, domain, thread_id FROM showcase_sessions WHERE id::text = $1", [id]);
      const row = result.rows[0] as { readonly id?: unknown; readonly domain?: unknown; readonly thread_id?: unknown } | undefined;
      return typeof row?.id === "string" && isDomain(row.domain) && typeof row.thread_id === "string"
        ? { id: row.id, domain: row.domain, threadId: row.thread_id }
        : null;
    },
    runMessage(session, request) {
      const domain = agents.get(session.domain);
      if (!domain) throw new Error("DOMAIN_AGENT_NOT_COMPILED");
      const strategy = request.strategy ?? "traditional";
      const ids = request.attachmentIds ?? [];
      const text = ids.length
        ? `${request.text.trim() || "Describe the attached images."}\n[Images attached to this message: ${String(ids.length)}.]`
        : request.text;
      return durability.withMetadata({
        strategy, text: request.text,
        resolveAttachments: () => ids.length ? media.resolve(session.id, ids) : Promise.resolve([]),
      }, () => domain[strategy].run({
        threadId: threadId(session.threadId),
        turnId: turnId(request.turnId),
        input: { text },
        hostContext: { sessionId: session.id, attachmentIds: ids },
        ...(request.selection ? { selection: { interactionId: interactionId(request.selection.interactionId), optionId: request.selection.optionId } } : {}),
      }));
    },
    getTrace: (session) => queryTrace(pool, session),
    async getJourney(session) {
      const domain = agents.get(session.domain);
      if (!domain) throw new Error("DOMAIN_AGENT_NOT_COMPILED");
      const [turnRows, trace] = await Promise.all([
        pool.query(
          "SELECT turn_id, result, committed_at::text, requested_strategy, user_text, attachments FROM ik_turn_results WHERE thread_id = $1 ORDER BY committed_at, turn_id",
          [session.threadId],
        ),
        queryTrace(pool, session),
      ]);
      const eventsByTurn = new Map<string, KernelEvent[]>();
      for (const record of trace) {
        if (!isKernelEvent(record.event)) continue;
        const current = eventsByTurn.get(record.turnId) ?? [];
        current.push(record.event);
        eventsByTurn.set(record.turnId, current);
      }
      const turns = turnRows.rows.flatMap((row: unknown): JourneyTurn[] => {
        if (typeof row !== "object" || row === null) return [];
        const record = row as Record<string, unknown>;
        if (typeof record["turn_id"] !== "string" || typeof record["committed_at"] !== "string" || !isTurnResult(record["result"])) return [];
        const result = record["result"];
        const events = eventsByTurn.get(record["turn_id"]) ?? [];
        const committedEvents = events.some(event => typeof event.correlationId === "string")
          ? events.filter(event => event.correlationId === result.traceId)
          : events;
        return [{
          turnId: record["turn_id"],
          committedAt: record["committed_at"],
          message: typeof record["user_text"] === "string" ? record["user_text"] : currentUserMessage(result),
          strategy: record["requested_strategy"] === "decision" ? "decision" : "traditional",
          attachments: Array.isArray(record["attachments"]) ? record["attachments"].filter(isMediaAttachment) : [],
          result,
          events: committedEvents.sort((left, right) => left.sequence - right.sequence),
        }];
      });
      return {
        session,
        agent: describeAgent(domain.definition),
        runtime: {
          model: config.chatModel,
          modelAdapter: config.modelProvider === "gemini" ? "GeminiModelGateway" : "OpenRouterModelGateway",
          durabilityAdapter: "PostgresDurability",
          eventAdapter: "PostgresEventSink",
          domainPort: "ShowcaseRepository",
        },
        turns,
      };
    },
    close: () => pool.end(),
  };
}

async function queryTrace(pool: pg.Pool, session: SessionRecord): Promise<readonly TraceRecord[]> {
  const result = await pool.query(
    "SELECT turn_id, sequence, event, occurred_at::text FROM ik_events WHERE thread_id = $1 ORDER BY ik_events.occurred_at, insertion_order",
    [session.threadId],
  );
  return result.rows.flatMap((row: unknown) => {
    if (typeof row !== "object" || row === null) return [];
    const record = row as Record<string, unknown>;
    return typeof record["turn_id"] === "string" && typeof record["sequence"] === "number" && typeof record["occurred_at"] === "string"
      ? [{ turnId: record["turn_id"], sequence: record["sequence"], event: record["event"], occurredAt: record["occurred_at"] }]
      : [];
  });
}

export function isDomain(value: unknown): value is Domain {
  return typeof value === "string" && DOMAINS.some((domain) => domain === value);
}

function redactEventData(data: unknown): unknown {
  if (Array.isArray(data)) return data.map(redactEventData);
  if (typeof data !== "object" || data === null) return data;
  return Object.fromEntries(Object.entries(data).map(([key, value]) => [
    key,
    /api.?key|token|password|secret/i.test(key) ? "[REDACTED]" : redactEventData(value),
  ]));
}

function describeAgent(definition: AgentDefinition): AgentManifestView {
  return {
    id: definition.id,
    version: definition.version,
    identity: definition.identity,
    capabilities: definition.capabilities.map((capability) => ({
      id: capability.id,
      version: capability.version,
      description: capability.description,
      effect: capability.effect,
      confirmation: capability.confirmation,
      requires: capability.requires.map((fact) => ({ type: fact.type, version: fact.version, description: fact.description })),
      provides: capability.provides.map((fact) => ({ type: fact.type, version: fact.version })),
      invalidates: capability.invalidates.map((fact) => ({ type: fact.type, version: fact.version })),
      integration: capabilityIntegration(capability.id),
      guidance: capability.guidance === undefined ? null : capability.guidance,
    })),
  };
}

function capabilityIntegration(capability: AgentDefinition["capabilities"][number]["id"]): Readonly<{ port: string | null; adapter: string }> {
  if (capability === "media.inspect") return { port: "MediaStore", adapter: "Multimodal image inspection" };
  if (["commerce.create-quote", "travel.create-itinerary", "support.create-ticket", "support.get-ticket-status"].includes(capability)) {
    return { port: "ShowcaseRepository", adapter: "PostgresShowcaseRepository" };
  }
  if (["commerce.search-products", "travel.search-destinations", "support.search-knowledge"].includes(capability)) {
    return { port: null, adapter: "Verified in-process dataset" };
  }
  return { port: null, adapter: "Pure domain capability" };
}

function isMediaAttachment(value: unknown): value is MediaAttachment {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Record<string, unknown>;
  return ["id", "name", "mimeType", "url"].every(key => typeof item[key] === "string");
}

function isKernelEvent(value: unknown): value is KernelEvent {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record["id"] === "string" && typeof record["type"] === "string" && typeof record["sequence"] === "number";
}

function isTurnResult(value: unknown): value is TurnResult {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record["turnId"] === "string" && typeof record["traceId"] === "string" && typeof record["response"] === "object" && record["response"] !== null && typeof record["checkpoint"] === "object" && record["checkpoint"] !== null;
}

function currentUserMessage(result: TurnResult): string {
  for (let index = result.checkpoint.messages.length - 1; index >= 0; index -= 1) {
    const message = result.checkpoint.messages[index];
    if (message?.role === "user") return message.content;
  }
  return "";
}
