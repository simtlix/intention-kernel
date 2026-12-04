import { randomUUID } from "node:crypto";

import type { ThreadId } from "intention-kernel";
import type { Pool } from "pg";

export interface CommerceQuoteInput {
  readonly productId: string;
  readonly productName: string;
  readonly quantity: number;
  readonly unitPrice: number;
}

export interface CommerceQuoteRecord extends CommerceQuoteInput {
  readonly id: string;
  readonly total: number;
}

export interface TravelItineraryInput {
  readonly destinationId: string;
  readonly destinationName: string;
  readonly startDate: string;
  readonly endDate: string;
}

export interface TravelItineraryRecord extends TravelItineraryInput {
  readonly id: string;
}

export interface SupportTicketDraft {
  readonly subject: string;
  readonly description: string;
}

export interface SupportTicketRecord extends SupportTicketDraft {
  readonly id: string;
  readonly status: "open" | "in_progress" | "resolved";
}

export interface ShowcaseRepository {
  createCommerceQuote(threadId: ThreadId, input: CommerceQuoteInput): Promise<CommerceQuoteRecord>;
  createTravelItinerary(threadId: ThreadId, input: TravelItineraryInput): Promise<TravelItineraryRecord>;
  createSupportTicket(threadId: ThreadId, input: SupportTicketDraft): Promise<SupportTicketRecord>;
  getSupportTicket(id: string): Promise<SupportTicketRecord | null>;
}

/** Domain write adapter used by all showcase agents. */
export class PostgresShowcaseRepository implements ShowcaseRepository {
  constructor(private readonly pool: Pool) {}

  async createCommerceQuote(threadId: ThreadId, input: CommerceQuoteInput): Promise<CommerceQuoteRecord> {
    const record: CommerceQuoteRecord = { ...input, id: randomUUID(), total: input.unitPrice * input.quantity };
    await this.pool.query(
      `INSERT INTO commerce_quotes(id, thread_id, product_id, quantity, total, payload)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [record.id, threadId, input.productId, input.quantity, record.total, JSON.stringify(record)],
    );
    return record;
  }

  async createTravelItinerary(threadId: ThreadId, input: TravelItineraryInput): Promise<TravelItineraryRecord> {
    const record: TravelItineraryRecord = { ...input, id: randomUUID() };
    await this.pool.query(
      `INSERT INTO travel_itineraries(id, thread_id, destination_id, start_date, end_date, payload)
       VALUES ($1, $2, $3, $4::date, $5::date, $6::jsonb)`,
      [record.id, threadId, input.destinationId, input.startDate, input.endDate, JSON.stringify(record)],
    );
    return record;
  }

  async createSupportTicket(threadId: ThreadId, input: SupportTicketDraft): Promise<SupportTicketRecord> {
    const record: SupportTicketRecord = { ...input, id: randomUUID(), status: "open" };
    await this.pool.query(
      `INSERT INTO support_tickets(id, thread_id, subject, description, status, payload)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [record.id, threadId, input.subject, input.description, record.status, JSON.stringify(record)],
    );
    return record;
  }

  async getSupportTicket(id: string): Promise<SupportTicketRecord | null> {
    const result = await this.pool.query("SELECT payload FROM support_tickets WHERE id::text = $1", [id]);
    const row = result.rows[0] as { readonly payload?: unknown } | undefined;
    return isSupportTicketRecord(row?.payload) ? row.payload : null;
  }
}

function isSupportTicketRecord(value: unknown): value is SupportTicketRecord {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record["id"] === "string" &&
    typeof record["subject"] === "string" &&
    typeof record["description"] === "string" &&
    (record["status"] === "open" || record["status"] === "in_progress" || record["status"] === "resolved");
}
