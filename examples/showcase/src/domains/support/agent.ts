import { agentId, capabilityId, defineAgent, defineCapability, factType } from "intention-kernel";
import { z } from "zod";

import { schemaFromZod } from "../../kernel/schemaAdapter.js";
import type { ShowcaseRepository, SupportTicketDraft } from "../ports.js";
import { newEvidenceId, normalize, requireFact, requirePort } from "../shared.js";
import { KNOWLEDGE } from "./data.js";

const answerFact = factType("support.knowledge-answer");
const draftFact = factType("support.ticket-draft");
const ticketFact = factType("support.ticket");
const statusFact = factType("support.ticket-status");

const knowledgeInput = z.strictObject({ question: z.string().trim().min(3) });
const knowledgeOutput = z.strictObject({ found: z.boolean(), articleId: z.string().nullable(), title: z.string().nullable(), answer: z.string() });
const answerKnowledge = defineCapability({
  id: capabilityId("support.search-knowledge"),
  version: 1,
  description: "Answer an informational support question from the verified knowledge base without starting, advancing, cancelling or replacing any pending workflow.",
  input: schemaFromZod(knowledgeInput),
  output: schemaFromZod(knowledgeOutput),
  requires: [],
  provides: [{ type: answerFact, version: 1 }],
  invalidates: [{ type: answerFact, version: 1 }],
  effect: "read",
  guidance: {
    whenToUse: ["The user asks for information or troubleshooting guidance."],
    whenNotToUse: ["The user explicitly asks to create or inspect a support ticket."],
    examples: ["How long does a refund take?", "What can I try when my card is declined?"],
  },
  execute(_context, input) {
    const query = normalize(input.question);
    const ranked = KNOWLEDGE.map((article) => ({
      article,
      score: article.keywords.filter((keyword) => query.includes(normalize(keyword))).length,
    })).sort((left, right) => right.score - left.score);
    const article = ranked[0]?.score === 0 ? undefined : ranked[0]?.article;
    const output = article === undefined
      ? { found: false, articleId: null, title: null, answer: "No verified article matched this question." }
      : { found: true, articleId: article.id, title: article.title, answer: article.body };
    const evidence = newEvidenceId("support-knowledge");
    return Promise.resolve({
      status: "completed" as const,
      output,
      facts: [{ type: answerFact, version: 1, value: output, evidenceIds: [evidence], dependsOn: [] }],
      evidence: [{ id: evidence, source: "external" as const, content: article === undefined ? "The verified support knowledge base had no matching article." : `Verified article ${article.title}: ${article.body}`, data: output }],
      artifacts: [],
    });
  },
});

const draftInput = z.strictObject({ subject: z.string().trim().min(3).max(120), description: z.string().trim().min(10).max(2000) });
const draftOutput = z.strictObject({ subject: z.string(), description: z.string() });
const prepareTicket = defineCapability({
  id: capabilityId("support.prepare-ticket"),
  version: 1,
  description: "Prepare a support ticket draft from an explicit subject and sufficiently detailed description; this does not create the ticket.",
  input: schemaFromZod(draftInput),
  output: schemaFromZod(draftOutput),
  requires: [],
  provides: [{ type: draftFact, version: 1 }],
  invalidates: [{ type: draftFact, version: 1 }, { type: ticketFact, version: 1 }],
  effect: "none",
  guidance: {
    whenToUse: ["The user wants support intervention and provides or clarifies the problem."],
    whenNotToUse: ["The user only wants an informational answer."],
    examples: ["Prepare a ticket: checkout rejects my valid card since yesterday"],
  },
  execute(_context, input) {
    const evidence = newEvidenceId("support-ticket-draft");
    return Promise.resolve({
      status: "completed" as const,
      output: input,
      facts: [{ type: draftFact, version: 1, value: input, evidenceIds: [evidence], dependsOn: [] }],
      evidence: [{ id: evidence, source: "user" as const, content: `Ticket draft subject: ${input.subject}. Description: ${input.description}`, data: input }],
      artifacts: [],
    });
  },
});

const emptyInput = z.strictObject({});
const ticketOutput = z.strictObject({ id: z.uuid(), subject: z.string(), description: z.string(), status: z.enum(["open", "in_progress", "resolved"]) });
const createTicket = defineCapability({
  id: capabilityId("support.create-ticket"),
  version: 1,
  description: "Persist the current prepared support ticket; only use after a ticket draft exists, and require explicit user confirmation before writing.",
  input: schemaFromZod(emptyInput),
  output: schemaFromZod(ticketOutput),
  requires: [{ type: draftFact, version: 1, description: "A prepared support ticket draft" }],
  provides: [{ type: ticketFact, version: 1 }],
  invalidates: [{ type: ticketFact, version: 1 }],
  effect: "write",
  confirmation: "required",
  guidance: {
    whenToUse: ["The user explicitly asks to create or submit the prepared ticket."],
    whenNotToUse: ["The user has only asked an informational question or has not provided a ticket problem."],
    examples: ["Submit that ticket", "Create it"],
  },
  async execute(context) {
    const draft = requireFact<SupportTicketDraft>(context.facts, draftFact);
    const repository = requirePort<ShowcaseRepository>(context, "repository");
    const { value: ticket } = await context.runEffect(context.turn.interaction?.id ?? context.intention.id, () => repository.createSupportTicket(context.execution.threadId, draft));
    const evidence = newEvidenceId("support-ticket");
    return {
      status: "completed" as const,
      output: ticket,
      facts: [{ type: ticketFact, version: 1, value: ticket, evidenceIds: [evidence], dependsOn: [{ type: draftFact, version: 1 }] }],
      evidence: [{ id: evidence, source: "external" as const, content: `Support ticket ${ticket.id} was created with status ${ticket.status} for ${ticket.subject}.`, data: ticket }],
      artifacts: [{ id: ticket.id, kind: "support-ticket", data: ticket }],
    };
  },
});

const statusInput = z.strictObject({ ticketId: z.uuid() });
const statusOutput = z.strictObject({ found: z.boolean(), ticket: ticketOutput.nullable() });
const ticketStatus = defineCapability({
  id: capabilityId("support.get-ticket-status"),
  version: 1,
  description: "Read the current status of a support ticket by its explicit ticket UUID or a uniquely known ticket ID from conversation facts.",
  input: schemaFromZod(statusInput),
  output: schemaFromZod(statusOutput),
  requires: [],
  provides: [{ type: statusFact, version: 1 }],
  invalidates: [{ type: statusFact, version: 1 }],
  effect: "read",
  async execute(context, input) {
    const repository = requirePort<ShowcaseRepository>(context, "repository");
    const ticket = await repository.getSupportTicket(input.ticketId);
    const output = { found: ticket !== null, ticket };
    const evidence = newEvidenceId("support-status");
    return {
      status: "completed" as const,
      output,
      facts: [{ type: statusFact, version: 1, value: output, evidenceIds: [evidence], dependsOn: [] }],
      evidence: [{ id: evidence, source: "external" as const, content: ticket === null ? `No support ticket was found with ID ${input.ticketId}.` : `Support ticket ${ticket.id} currently has status ${ticket.status}.`, data: output }],
      artifacts: [],
    };
  },
});

export const supportAgent = defineAgent({
  id: agentId("showcase.support"),
  version: 1,
  identity: "A grounded support assistant. Answer verified questions without disturbing pending work, prepare clear ticket drafts, and create tickets only after explicit confirmation.",
  capabilities: [answerKnowledge, prepareTicket, createTicket, ticketStatus],
  policies: [],
  modelPolicy: {},
});
