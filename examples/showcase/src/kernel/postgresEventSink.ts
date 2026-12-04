import type { EventSink, KernelEvent } from "intention-kernel";
import type { Pool } from "pg";
import type { RoutingMode } from "./postgresDurability.js";

/** Persist redacted causal events for trace retrieval. */
export class PostgresEventSink implements EventSink {
  constructor(private readonly pool: Pool, private readonly routingMode?: () => RoutingMode | undefined) {}

  async emit(event: KernelEvent): Promise<void> {
    const strategy = this.routingMode?.();
    const data = event.data;
    const record = strategy && typeof data === "object" && data !== null &&
      (event.type === "turn.started" || ("task" in data && data.task === "capability.select"))
      ? { ...event, data: { ...data, requestedStrategy: strategy } } : event;
    await this.pool.query(
      `INSERT INTO ik_events(thread_id, turn_id, sequence, event, occurred_at)
       VALUES ($1, $2, $3, $4::jsonb, $5::timestamptz)
       ON CONFLICT (thread_id, turn_id, correlation_id, sequence) DO NOTHING`,
      [event.threadId, event.turnId, event.sequence, JSON.stringify(record), event.occurredAt],
    );
  }
}
