import { randomUUID } from "node:crypto";

import {
  capabilityId,
  threadId,
  turnId,
  type DurableEffectIdentity,
  type KernelCheckpoint,
  type KernelEvent,
  type ModelRequest,
} from "intention-kernel";
import pg from "pg";
import { z } from "zod";

import { loadConfig } from "../src/config.js";
import { GeminiModelGateway } from "../src/kernel/geminiModelGateway.js";
import { PostgresDurability } from "../src/kernel/postgresDurability.js";
import { PostgresEventSink } from "../src/kernel/postgresEventSink.js";
import { schemaFromZod } from "../src/kernel/schemaAdapter.js";

const config = loadConfig();
const pool = new pg.Pool({ connectionString: config.databaseUrl });
const suffix = randomUUID();
const currentThread = threadId(`adapter-${suffix}`);
const firstTurn = turnId(`turn-${suffix}`);
const effect: DurableEffectIdentity = {
  idempotencyKey: `adapter-effect-${suffix}`,
  capabilityId: capabilityId("adapter.write"),
  stepId: `step-${suffix}` as DurableEffectIdentity["stepId"],
};

try {
  const gateway = new GeminiModelGateway({
    apiKey: config.geminiApiKey,
    defaultModel: config.geminiModel,
    timeoutMs: 45_000,
  });
  const outputSchema = schemaFromZod(z.object({ ok: z.literal(true), summary: z.string().min(1) }).strict());
  const modelRequest: ModelRequest<{ readonly ok: true; readonly summary: string }> = {
    task: "adapter.conformance",
    system: "Return valid JSON with ok=true and a five-word summary confirming structured output.",
    input: { purpose: "Verify the real Gemini structured-output adapter." },
    outputSchema,
    capabilities: [],
    signal: AbortSignal.timeout(45_000),
  };
  const modelResult = await gateway.invoke(modelRequest);
  assert(modelResult.value.summary.trim().length > 0, "Gemini structured output was not validated");

  const durability = new PostgresDurability(pool);
  let externalCalls = 0;
  const checkpoint: KernelCheckpoint = {
    schemaVersion: 1,
    revision: 1,
    agentFingerprint: "adapter-conformance",
    messages: [],
    facts: [],
    agenda: [],
    effects: [],
  };
  await durability.withTurn({ threadId: currentThread, turnId: firstTurn }, async (scope) => {
    assert(scope.priorResult === null, "Fresh turn unexpectedly had a prior result");
    const executed = await scope.runEffect(effect, (authority) => {
      assert(authority.idempotencyKey === effect.idempotencyKey, "Effect authority has a different key");
      externalCalls += 1;
      return Promise.resolve({ stored: true, receiptId: authority.receiptId });
    });
    assert(executed.value.stored, "Durable effect did not return its value");
    assert(executed.receipt.id === executed.value.receiptId, "Executed effect has a different receipt");
    await scope.commit({ value: { committed: true }, checkpoint });
  });

  await durability.withTurn({ threadId: currentThread, turnId: firstTurn }, (scope) => {
    assert(scope.priorResult !== null, "Duplicate turn did not return its durable result");
    return Promise.resolve();
  });
  await durability.withTurn({ threadId: currentThread, turnId: turnId(`turn-reuse-${suffix}`) }, async (scope) => {
    const replayed = await scope.runEffect(effect, () => {
      externalCalls += 1;
      return Promise.resolve({ stored: false, receiptId: "" });
    });
    assert(replayed.value.stored, "Completed effect was not replayed from its receipt");
    assert(replayed.receipt.id === replayed.value.receiptId, "Replay returned a different effect receipt");
  });
  assert(externalCalls === 1, "The same durable effect executed more than once");

  const eventSink = new PostgresEventSink(pool);
  const event: KernelEvent = {
    id: randomUUID(),
    type: "adapter.verified",
    version: 1,
    occurredAt: new Date().toISOString(),
    threadId: currentThread,
    turnId: firstTurn,
    sequence: 1,
    correlationId: suffix,
    category: "audit",
    data: { model: modelResult.model, structured: true },
  };
  await eventSink.emit(event);
  const persisted = await pool.query(
    `SELECT
       (SELECT count(*)::int FROM ik_turn_results WHERE thread_id = $1) AS turns,
       (SELECT count(*)::int FROM ik_effects WHERE thread_id = $1 AND status = 'completed') AS effects,
       (SELECT count(*)::int FROM ik_events WHERE thread_id = $1) AS events`,
    [currentThread],
  );
  const row = persisted.rows[0] as { turns: number; effects: number; events: number } | undefined;
  assert(row?.turns === 1 && row.effects === 1 && row.events === 1, "PostgreSQL adapter evidence is incomplete");
  process.stdout.write(JSON.stringify({
    status: "passed",
    provider: modelResult.provider,
    model: modelResult.model,
    structuredOutput: true,
    durableTurns: row.turns,
    durableEffects: row.effects,
    persistedEvents: row.events,
  }, null, 2) + "\n");
} finally {
  await pool.end();
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
