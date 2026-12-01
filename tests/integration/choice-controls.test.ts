import { describe, expect, it } from "vitest";

import { capabilityId, interactionId } from "../../src/contracts/ids.js";
import { buildResponseBrief, buildResponseDelivery } from "../../src/composer/buildResponseBrief.js";
import type { Interaction } from "../../src/contracts/interaction.js";
import type { ModelGateway, ModelRequest, ModelResult } from "../../src/contracts/model.js";
import type { ContextSnapshot } from "../../src/context/buildContextSnapshot.js";
import { interpretTurn } from "../../src/interpreter/interpretTurn.js";
import { observeModelRequest } from "../../src/runtime/modelObservation.js";

const control = {
  id: "more", label: "Browse more entries", value: { operation: "next-page" },
  targetCapabilityId: capabilityId("inventory.list"),
};
const choice: Interaction = {
  id: interactionId("inventory-page"), kind: "choice", requestedFacts: [],
  capabilityId: capabilityId("inventory.list"), goal: "Which item would you like?",
  options: [{ id: "item", label: "First item", value: { item: "first" }, targetCapabilityId: capabilityId("inventory.pick") }, control],
};
const text = "Show me the rest";
const context: ContextSnapshot = {
  conversation: { recentMessages: [], totalMessages: 0 },
  currentMessage: { role: "user", content: text, at: "2026-09-06T12:00:00.000Z", index: 0 },
  facts: [], agenda: [], decisions: [], policies: [], selectedModelGuidancePolicies: [], omissions: [],
  interaction: choice,
  capabilities: ["inventory.list", "inventory.pick"].map((id) => ({
    id: capabilityId(id), description: id, inputSchema: { type: "object", additionalProperties: true },
    availability: "ready", blockedBy: [],
  })),
  agent: { id: "test", version: 1, identity: "Test agent", modelPolicy: {} },
};

class ControlGateway implements ModelGateway {
  readonly requests: ModelRequest<unknown>[] = [];
  invoke<T>(request: ModelRequest<T>): Promise<ModelResult<T>> {
    this.requests.push(request);
    const answerToInteraction = { interactionId: choice.id, value: control.value, evidence: text };
    const proposedOption = (request.input as { proposedOption?: { id: string } }).proposedOption;
    const value = request.task === "interaction-answer.review"
      ? { decision: proposedOption?.id === control.id ? "selected" : "not_selection", ...(proposedOption?.id === control.id ? { optionId: control.id } : {}), rationale: "The user requests the offered navigation control, not an inventory item." }
      : {
          answerToInteraction, contradictions: [],
          intentions: request.task === "turn.interpret.repair" ? [{
            objective: "Browse more entries", proposedCapability: "inventory.list", input: { request: text },
            resolution: "resolved", references: [], evidence: [{ text, meaning: "Request more entries", messageIndex: 0 }],
          }] : [],
        };
    return Promise.resolve({ value: value as T, provider: "test", model: "test", durationMs: 1 });
  }
}

describe("ordinary choice navigation controls", () => {
  it("reviews the exact offered control after repairing its missing owning operation", async () => {
    const gateway = new ControlGateway();
    const result = await interpretTurn({
      snapshot: context, gateway, signal: AbortSignal.timeout(2_000),
      selection: { mode: "conversational", capabilityIds: context.capabilities.map(({ id }) => id), evidence: [], rationale: "Responding to the active list." },
    });
    expect(result.answerToInteraction?.value).toEqual(control.value);
    expect(result.intentions.map(({ proposedCapability }) => proposedCapability)).toEqual(["inventory.list"]);
    expect(gateway.requests.map(({ task }) => task)).toEqual(["turn.interpret", "turn.interpret.repair", "interaction-answer.review"]);
    const review = gateway.requests.at(-1);
    expect(review?.input).toMatchObject({ proposedOption: { position: 2, ...control } });
    expect(review?.system).toContain("navigation");
    expect(context.interaction?.options).toHaveLength(2);
  });

  it("preserves the reviewed option and current positions in the auditable request", async () => {
    const gateway = new ControlGateway();
    await interpretTurn({ snapshot: context, gateway, signal: AbortSignal.timeout(2_000),
      selection: { mode: "conversational", capabilityIds: context.capabilities.map(({ id }) => id), evidence: [], rationale: "Browse the active list." } });
    const review = gateway.requests.at(-1);
    expect(review).toBeDefined();
    expect(observeModelRequest(review as ModelRequest<unknown>)).toMatchObject({
      currentChoice: { id: choice.id, options: [{ position: 1 }, { position: 2 }] },
      proposedOption: { position: 2, ...control },
    });
  });
});

describe("delivery of a pending choice", () => {
  const state = (interaction = choice, message = "Which options did you offer?") => ({
    plan: { steps: [], responseGoal: "Respond" },
    context: { ...context, interaction: choice, currentMessage: { ...context.currentMessage, content: message } },
    reduction: {
      checkpoint: { schemaVersion: 1 as const, revision: 1, agentFingerprint: "demo", interaction,
        facts: [], agenda: [], effects: [], messages: [] },
      evidence: [], issues: [], results: [], artifacts: [], publishedFacts: [], invalidatedFacts: [],
    },
  });

  it("keeps an unchanged choice clickable and exposes only its historical labels to the composer", () => {
    const options = state();
    expect(buildResponseDelivery(options).interaction).toBeUndefined();
    expect(buildResponseDelivery(options).canonicalFallback).toBeUndefined();
    const historical = buildResponseBrief(options).evidence.find(item => item.id === "conversation.previous-choice");
    expect(historical?.data).toEqual({ labels: choice.options?.map(option => option.label) });
    expect(options.reduction.checkpoint.interaction).toEqual(choice);
    const protectedChoice = { ...choice, protectedCanonicalMessage: "Private" };
    const guarded = state(protectedChoice);
    expect(buildResponseBrief({ ...guarded, context: { ...guarded.context, interaction: protectedChoice } })
      .evidence.some(item => item.id === "conversation.previous-choice")).toBe(false);
  });

  it("requires an exact current quote to resend the unchanged menu and preserves option IDs", async () => {
    const quote = "Show the menu again";
    const options = state(choice, quote);
    const gateway: ModelGateway = { invoke: <T>(request: ModelRequest<T>) => {
      const value = request.task === "turn.interpret"
        ? { intentions: [], contradictions: [], repeatChoiceRequest: quote }
        : { verdict: "unsupported", optionId: null, rationale: "The message asks to see the menu again." };
      return Promise.resolve({ value: value as T, provider: "test", model: "test" });
    } };
    const batch = await interpretTurn({ snapshot: options.context, gateway, signal: AbortSignal.timeout(2000),
      selection: { mode: "conversational", capabilityIds: [], evidence: [], rationale: "Resend the menu" } });
    expect(batch.repeatChoiceRequest).toBe(quote);
    expect(buildResponseDelivery({ ...options, batch }).interaction).toEqual(choice);
    expect(buildResponseDelivery({ ...state(choice, "thanks"), batch }).interaction).toBeUndefined();
    expect(buildResponseDelivery({ ...options, batch: { ...batch, answerToInteraction: {
      interactionId: choice.id, value: control.value, evidence: quote,
    } } }).interaction).toBeUndefined();
  });

  it("publishes a refreshed menu even when it reuses the previous interaction ID", () => {
    const updated = { ...choice, options: [control] };
    expect(buildResponseDelivery(state(updated)).interaction).toEqual(updated);
    const options = state();
    expect(buildResponseDelivery({ ...options, plan: { ...options.plan, interaction: choice } }).interaction).toEqual(choice);
  });
});
