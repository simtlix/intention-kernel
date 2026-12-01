import { describe, expect, it } from "vitest";
import { buildResponseBrief, composeResponse, evidenceId, ModelGatewayError, type TurnReduction } from "../../src/internal.js";
import { buildResponseDelivery } from "../../src/composer/buildResponseBrief.js";
import { agentId, capabilityId, createKernel, defineAgent, defineCapability, defineSchema, threadId, turnId,
  type ModelGateway, type ModelRequest, type ModelResult } from "../../src/index.js";
import { createMemoryDurability } from "../../src/testing/index.js";

const reduction: TurnReduction = {
  checkpoint: { schemaVersion: 1, revision: 1, agentFingerprint: "fixture", messages: [], facts: [], agenda: [], effects: [] },
  publishedFacts: [], invalidatedFacts: [], evidence: [], artifacts: [], issues: [], results: [],
};
const obligation = {
  response: { message: "The original quotation was created.", claims: [], required: true as const },
  evidence: [{ id: evidenceId("receipt:original"), source: "external" as const, content: "Original quotation receipt" }],
  artifacts: [{ id: "original-document", kind: "document", data: { id: "quote-original" } }],
};

describe("pending delivery obligations", () => {
  it("carries a host obligation through the compiled runtime and the durable result", async () => {
    const memory = createMemoryDurability();
    const gateway: ModelGateway = {
      invoke<T>(request: ModelRequest<T>): Promise<ModelResult<T>> {
        const value = request.task === "capability.select"
          ? { mode: "conversational", capabilityIds: [], rationale: "User acknowledgement",
            evidence: [{ text: "Gracias", meaning: "Acknowledgement", messageIndex: 0 }] }
          : request.task === "turn.interpret" ? { intentions: [], contradictions: [] } : undefined;
        if (value === undefined) throw new Error(`Unexpected model task: ${request.task}`);
        return Promise.resolve({ value: value as T, provider: "fixture", model: "fixture", durationMs: 1 });
      },
    };
    const schema = defineSchema<Record<string, unknown>>({ vendor: "fixture", validate: value => ({ value: value as Record<string, unknown> }), jsonSchema: () => ({ type: "object" }) });
    const capability = defineCapability({ id: capabilityId("read.fixture"), version: 1, description: "Read data", input: schema, output: schema,
      requires: [], provides: [], effect: "read", execute: () => { throw new Error("Historical outcome must not execute work"); } });
    const agent = await createKernel({ modelGateway: gateway, durability: {
      withTurn: (identity, operation) => memory.withTurn(identity, scope => operation({ ...scope, pendingDeliveries: [obligation] })),
    } }).compile(defineAgent({ id: agentId("pending-delivery"), version: 1, identity: "A helpful agent", capabilities: [capability], policies: [], modelPolicy: {} }));
    const result = await agent.run({ threadId: threadId("delivery"), turnId: turnId("one"), input: { text: "Gracias" } });
    expect(result.response.message).toContain(obligation.response.message);
    expect(result.response.artifacts).toEqual(obligation.artifacts);
    expect(result.checkpoint.facts).toEqual([]);
    const replay = await agent.run({ threadId: threadId("delivery"), turnId: turnId("one"), input: { text: "Gracias" } });
    expect(replay.replayed).toBe(true);
    expect(replay.response).toEqual(result.response);
  });

  it("retains an omitted real outcome without presenting it as current plan work or facts", async () => {
    const input = { plan: { steps: [], responseGoal: "Respond to the latest message" }, reduction, pendingDeliveries: [obligation] };
    const brief = buildResponseBrief(input);
    expect(brief.requiredResponses).toEqual([obligation.response]);
    expect(brief.evidence).toContainEqual(obligation.evidence[0]);
    expect(brief.facts).toEqual([]);
    expect(brief.completed).toEqual([]);
    const response = await composeResponse({ brief, delivery: buildResponseDelivery(input), signal: AbortSignal.timeout(1000),
      gateway: { invoke: () => { throw new Error("unavailable model"); } } });
    expect(response.message).toContain("original quotation");
    expect(response.artifacts).toEqual(obligation.artifacts);
    expect(response.grounded).toBe(true);
  });

  it("keeps the new pending question alongside a required receipt", async () => {
    const input = { plan: { steps: [], responseGoal: "Clarify the amended request" },
      reduction: { ...reduction, checkpoint: { ...reduction.checkpoint,
        interaction: { id: "new-confirmation" as never, kind: "confirmation" as const, requestedFacts: [], goal: "Do you want a different quotation?" } } },
      pendingDeliveries: [obligation] };
    const response = await composeResponse({ brief: buildResponseBrief(input), delivery: buildResponseDelivery(input),
      signal: AbortSignal.timeout(1000), gateway: { invoke: () => { throw new Error("unavailable model"); } } });
    expect(response.message).toContain("original quotation");
    expect(response.message).toContain("different quotation");
    expect(response.interaction?.id).toBe("new-confirmation");
  });

  it("never substitutes an old receipt for uncovered newly completed work when composition fails", async () => {
    const input = { plan: { steps: [], responseGoal: "Answer both requests" }, reduction, pendingDeliveries: [obligation] };
    const brief = { ...buildResponseBrief(input), completed: [{ stepId: "new-step" as never, capabilityId: "catalog.read" as never,
      objective: "New catalog request", output: { result: "new data" }, evidenceIds: [] }] };
    await expect(composeResponse({ brief, delivery: buildResponseDelivery(input), signal: AbortSignal.timeout(1000),
      gateway: { invoke: () => { throw new ModelGatewayError({ code: "MODEL_OUTPUT_INVALID", message: "Unavailable", retryable: false }); } } }))
      .rejects.toBeInstanceOf(ModelGatewayError);
  });
});
