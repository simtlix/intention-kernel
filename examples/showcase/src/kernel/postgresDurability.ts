import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";

import {
  DurabilityError,
  EffectNotAppliedError,
  EffectUncertainError,
  effectId,
  type DurableEffectIdentity,
  type Durability,
  type DurableTurnResult,
  type DurableTurnScope,
  type EffectAuthority,
  type EffectReceipt,
  type KernelCheckpoint,
  type KernelEvent,
  type ThreadId,
  type TurnId,
} from "intention-kernel";
import type { Pool, PoolClient } from "pg";
import type { MediaAttachment } from "../media/store.js";

export type RoutingMode = "traditional" | "decision";

interface TurnMetadata {
  readonly strategy: RoutingMode;
  readonly text: string;
  readonly resolveAttachments: () => Promise<readonly MediaAttachment[]>;
}

/** PostgreSQL durability adapter with per-thread locking and durable effect receipts. */
export class PostgresDurability implements Durability {
  readonly #metadata = new AsyncLocalStorage<TurnMetadata>();
  constructor(private readonly pool: Pool) {}

  withMetadata<T>(metadata: TurnMetadata, operation: () => Promise<T>): Promise<T> {
    return this.#metadata.run(metadata, operation);
  }

  get requestedStrategy(): RoutingMode | undefined {
    return this.#metadata.getStore()?.strategy;
  }

  async withTurn<T>(
    identity: { readonly threadId: ThreadId; readonly turnId: TurnId },
    operation: (scope: DurableTurnScope) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    await client.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [identity.threadId]);
    try {
      const checkpoint = await loadCheckpoint(client, identity.threadId);
      const priorResult = await loadPriorResult(client, identity.threadId, identity.turnId);
      const metadata = this.#metadata.getStore();
      const attachments = !priorResult && metadata ? await metadata.resolveAttachments() : [];
      let committed = false;
      const scope: DurableTurnScope = {
        checkpoint,
        priorResult,
        runEffect: <TValue>(effect: DurableEffectIdentity, effectOperation: (authority: EffectAuthority) => Promise<TValue>) =>
          this.#runEffect(identity, effect, effectOperation),
        commit: async <TValue>(result: DurableTurnResult<TValue>, outbox: readonly KernelEvent[] = []) => {
          if (committed) throw durabilityError("TURN_ALREADY_COMMITTED", false);
          const expectedRevision = (checkpoint?.revision ?? 0) + 1;
          if (result.checkpoint.revision !== expectedRevision) {
            throw new DurabilityError({
              code: "CHECKPOINT_REVISION_CONFLICT",
              message: "The checkpoint revision is not the expected successor.",
              retryable: true,
              context: { expectedRevision, actualRevision: result.checkpoint.revision },
            });
          }
          await commitTurn(client, identity, result, outbox, metadata, attachments);
          committed = true;
        },
      };
      return await operation(scope);
    } finally {
      try {
        await client.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [identity.threadId]);
      } finally {
        client.release();
      }
    }
  }

  async #runEffect<TValue>(
    identity: { readonly threadId: ThreadId; readonly turnId: TurnId },
    effect: DurableEffectIdentity,
    operation: (authority: EffectAuthority) => Promise<TValue>,
  ): Promise<{ readonly value: TValue; readonly receipt: EffectReceipt<TValue> }> {
    const existing = await this.pool.query(
      "SELECT capability_id, status, value, receipt FROM ik_effects WHERE thread_id = $1 AND idempotency_key = $2",
      [identity.threadId, effect.idempotencyKey],
    );
    const row = existing.rows[0] as EffectRow | undefined;
    if (row !== undefined && row.capability_id !== effect.capabilityId) {
      throw new DurabilityError({
        code: "IDEMPOTENCY_KEY_COLLISION",
        message: "An idempotency key was reused for a different capability.",
        retryable: false,
        context: { idempotencyKey: effect.idempotencyKey },
      });
    }
    if (row?.status === "completed") {
      return { value: row.value as TValue, receipt: asReceipt<TValue>(row.receipt) };
    }
    if (row?.status === "prepared" || row?.status === "uncertain") {
      if (row.status === "prepared") {
        await this.pool.query(
          "UPDATE ik_effects SET status = 'uncertain', receipt = jsonb_set(receipt, '{status}', '\"uncertain\"'), updated_at = now() WHERE thread_id = $1 AND idempotency_key = $2",
          [identity.threadId, effect.idempotencyKey],
        );
      }
      throw uncertain(effect.idempotencyKey);
    }

    const now = new Date().toISOString();
    const prepared: EffectReceipt = {
      id: row === undefined ? effectId(randomUUID()) : asReceipt(row.receipt).id,
      idempotencyKey: effect.idempotencyKey,
      capabilityId: effect.capabilityId,
      turnId: identity.turnId,
      stepId: effect.stepId,
      status: "prepared",
      createdAt: row === undefined ? now : asReceipt(row.receipt).createdAt,
      updatedAt: now,
    };
    await this.pool.query(
      `INSERT INTO ik_effects(thread_id, idempotency_key, capability_id, turn_id, step_id, status, value, receipt, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'prepared', NULL, $6::jsonb, $7, $7)
       ON CONFLICT (thread_id, idempotency_key) DO UPDATE SET
         turn_id = EXCLUDED.turn_id, step_id = EXCLUDED.step_id, status = 'prepared', value = NULL,
         receipt = EXCLUDED.receipt, updated_at = EXCLUDED.updated_at`,
      [identity.threadId, effect.idempotencyKey, effect.capabilityId, identity.turnId, effect.stepId, JSON.stringify(prepared), now],
    );

    try {
      const value = await operation({ receiptId: prepared.id, idempotencyKey: effect.idempotencyKey });
      const completed: EffectReceipt<TValue> = { ...prepared, status: "completed", data: value, updatedAt: new Date().toISOString() };
      await this.pool.query(
        "UPDATE ik_effects SET status = 'completed', value = $3::jsonb, receipt = $4::jsonb, updated_at = now() WHERE thread_id = $1 AND idempotency_key = $2",
        [identity.threadId, effect.idempotencyKey, toJsonParameter(value), JSON.stringify(completed)],
      );
      return { value, receipt: completed };
    } catch (error) {
      if (error instanceof EffectNotAppliedError) {
        const failed = { ...prepared, status: "failed" as const, updatedAt: new Date().toISOString() };
        await this.pool.query(
          "UPDATE ik_effects SET status = 'failed', receipt = $3::jsonb, updated_at = now() WHERE thread_id = $1 AND idempotency_key = $2",
          [identity.threadId, effect.idempotencyKey, JSON.stringify(failed)],
        );
        throw error;
      }
      const uncertainReceipt = { ...prepared, status: "uncertain" as const, updatedAt: new Date().toISOString() };
      await this.pool.query(
        "UPDATE ik_effects SET status = 'uncertain', receipt = $3::jsonb, updated_at = now() WHERE thread_id = $1 AND idempotency_key = $2",
        [identity.threadId, effect.idempotencyKey, JSON.stringify(uncertainReceipt)],
      );
      throw uncertain(effect.idempotencyKey, error);
    }
  }
}

interface EffectRow {
  readonly capability_id: string;
  readonly status: "prepared" | "completed" | "failed" | "uncertain";
  readonly value: unknown;
  readonly receipt: unknown;
}

async function loadCheckpoint(client: PoolClient, threadId: ThreadId): Promise<KernelCheckpoint | null> {
  const loaded = await client.query("SELECT checkpoint FROM ik_checkpoints WHERE thread_id = $1", [threadId]);
  if (loaded.rows.length === 0) return null;
  return asCheckpoint(Reflect.get(loaded.rows[0] as object, "checkpoint"));
}

async function loadPriorResult(
  client: PoolClient,
  threadId: ThreadId,
  turnId: TurnId,
): Promise<DurableTurnResult | null> {
  const loaded = await client.query(
    "SELECT result, checkpoint FROM ik_turn_results WHERE thread_id = $1 AND turn_id = $2",
    [threadId, turnId],
  );
  if (loaded.rows.length === 0) return null;
  const row = loaded.rows[0] as object;
  return { value: Reflect.get(row, "result"), checkpoint: asCheckpoint(Reflect.get(row, "checkpoint")) };
}

async function commitTurn<TValue>(
  client: PoolClient,
  identity: { readonly threadId: ThreadId; readonly turnId: TurnId },
  result: DurableTurnResult<TValue>,
  outbox: readonly KernelEvent[],
  metadata: TurnMetadata | undefined,
  attachments: readonly MediaAttachment[],
): Promise<void> {
  await client.query("BEGIN");
  try {
    await client.query(
      `INSERT INTO ik_turn_results(thread_id, turn_id, result, checkpoint, requested_strategy, user_text, attachments)
       VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6, $7::jsonb)`,
      [identity.threadId, identity.turnId, JSON.stringify(result.value), JSON.stringify(result.checkpoint),
        metadata?.strategy ?? "traditional", metadata?.text ?? null, JSON.stringify(attachments)],
    );
    await client.query(
      `INSERT INTO ik_checkpoints(thread_id, revision, agent_fingerprint, checkpoint, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, now())
       ON CONFLICT (thread_id) DO UPDATE SET
         revision = EXCLUDED.revision, agent_fingerprint = EXCLUDED.agent_fingerprint,
         checkpoint = EXCLUDED.checkpoint, updated_at = now()`,
      [identity.threadId, result.checkpoint.revision, result.checkpoint.agentFingerprint, JSON.stringify(result.checkpoint)],
    );
    for (const event of outbox) {
      await client.query(
        `INSERT INTO ik_events(thread_id, turn_id, sequence, event, occurred_at)
         VALUES ($1, $2, $3, $4::jsonb, $5::timestamptz)
         ON CONFLICT (thread_id, turn_id, correlation_id, sequence) DO NOTHING`,
        [event.threadId, event.turnId, event.sequence, JSON.stringify(event), event.occurredAt],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

function asCheckpoint(value: unknown): KernelCheckpoint {
  if (typeof value !== "object" || value === null || Reflect.get(value, "schemaVersion") !== 1) {
    throw durabilityError("INVALID_CHECKPOINT", false);
  }
  return structuredClone(value) as KernelCheckpoint;
}

function asReceipt<T = unknown>(value: unknown): EffectReceipt<T> {
  if (typeof value !== "object" || value === null || typeof Reflect.get(value, "idempotencyKey") !== "string") {
    throw durabilityError("INVALID_EFFECT_RECEIPT", false);
  }
  return structuredClone(value) as EffectReceipt<T>;
}

function durabilityError(code: string, retryable: boolean): DurabilityError {
  return new DurabilityError({ code, message: "PostgreSQL durability contract violation.", retryable });
}

function uncertain(idempotencyKey: string, cause?: unknown): EffectUncertainError {
  return new EffectUncertainError({
    code: "EFFECT_UNCERTAIN",
    message: "The external effect may have happened and will not be retried automatically.",
    retryable: false,
    context: { idempotencyKey },
    ...(cause === undefined ? {} : { cause }),
  });
}

function toJsonParameter(value: unknown): string {
  if (value === undefined) return "null";
  return JSON.stringify(value);
}
