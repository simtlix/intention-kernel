import { afterEach, describe, expect, it, vi } from "vitest";

import { capabilityId, createDecisionsApiModel, createGeminiDecisionsModel, type ModelRequest } from "../../src/index.js";
import { createCapabilitySelectionSchema } from "../../src/interpreter/schemas.js";

const endpoint = "https://decisions.example/v1/decisions";
const model = "decision-test";
const apiKey = "test-credential";
const compare = capabilityId("vehicle.compare");
const finance = capabilityId("finance.simulate");
const fragments = ["Compará los dos autos.", "Simulá la financiación."] as const;
const modes = ["selected", "selected_with_control", "control", "conversational", "no_match"];
const fragmentKeys = ["f0", "f1", "none"];

function selectorRequest(content = fragments.join(" ")): ModelRequest<unknown> {
  return {
    task: "capability.select", model: "traditional-selector", system: "Resolved host routing instructions",
    input: {
      conversation: { messages: [], totalMessages: 5 },
      currentMessage: { index: 5, role: "user", content },
    },
    capabilities: [
      { detail: "summary", id: compare, description: "Compare vehicles", availability: "ready", blockedBy: [] },
      { detail: "summary", id: finance, description: "Simulate financing", availability: "blocked", blockedBy: ["price"] },
    ],
    outputSchema: createCapabilitySelectionSchema([compare, finance]),
    signal: new AbortController().signal,
  };
}

function choice(selected: string, keys: readonly string[]) {
  return { type: "choice", choice: selected,
    probabilities: Object.fromEntries(keys.map(key => [key, key === selected ? 1 : 0])) };
}

function binary(yes: boolean) {
  return { type: "noul", noul: yes ? 1 : 0 };
}

function answers(): Record<string, unknown> {
  return {
    mode: choice("selected", modes), c0: binary(true), c1: binary(true),
    mode_evidence: choice("f0", fragmentKeys), control_evidence: choice("none", fragmentKeys),
    e0: choice("f0", fragmentKeys), e1: choice("f1", fragmentKeys),
  };
}

function mockReply(values: Record<string, unknown>) {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ model: "served-revision", answers: values }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe("Decisions HTTP model", () => {
  it("evaluates independent capabilities together, including blocked contracts, and binds literal evidence", async () => {
    const fetchMock = mockReply(answers());
    const request = selectorRequest();
    const result = await createDecisionsApiModel({ endpoint, model, apiKey, maxQuestions: 7 }).select(request);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const call = fetchMock.mock.calls[0];
    const url = call?.[0];
    expect(url instanceof Request ? url.url : url instanceof URL ? url.href : url).toBe(endpoint);
    const options = call?.[1];
    expect(options?.method).toBe("POST");
    expect(new Headers(options?.headers).get("Authorization")).toBe("Bearer " + apiKey);
    const payload = await new Response(options?.body).json() as {
      model: string; state: string; questions: Record<string, { type: string }>;
    };
    expect(payload.model).toBe(model);
    expect(JSON.parse(payload.state)).toMatchObject({
      routingInstructions: request.system, context: request.input, capabilities: request.capabilities,
    });
    expect(payload.questions).toMatchObject({ mode: { type: "choice" }, c0: { type: "noul" }, c1: { type: "noul" } });
    expect(result?.model).toBe("served-revision");
    expect(result?.value).toMatchObject({ mode: "selected", capabilityIds: [compare, finance] });
    const value = result?.value as { evidence?: { text: string; messageIndex: number }[] } | undefined;
    for (const text of fragments) expect(value?.evidence).toContainEqual(expect.objectContaining({ text, messageIndex: 5 }));
  });

  it("binds cancellation and a requested operation to their respective evidence", async () => {
    const cancellation = "Cancelá la comparación pendiente.";
    mockReply({ ...answers(), mode: choice("selected_with_control", modes), c0: binary(false),
      control_evidence: choice("f0", fragmentKeys), e0: choice("none", fragmentKeys) });
    const result = await createDecisionsApiModel({ endpoint, model, apiKey }).select(selectorRequest(cancellation + " " + fragments[1]));
    expect(result?.value).toMatchObject({ mode: "selected_with_control", capabilityIds: [finance] });
  });

  it("preserves both meanings of a single unpunctuated clause judged to support both", async () => {
    const text = "Cancelá la comparación pendiente y simulá mi financiación";
    const references = ["f0", "none"];
    mockReply({
      mode: choice("selected_with_control", modes), c0: binary(false), c1: binary(true),
      mode_evidence: choice("f0", references), control_evidence: choice("f0", references),
      e0: choice("none", references), e1: choice("f0", references),
    });
    const result = await createDecisionsApiModel({ endpoint, model, apiKey }).select(selectorRequest(text));
    expect(result?.value).toMatchObject({ mode: "selected_with_control", capabilityIds: [finance] });
    const value = result?.value as { evidence: { text: string; messageIndex: number; meaning: string }[] };
    expect(new Set(value.evidence.map(entry => entry.meaning)).size).toBeGreaterThanOrEqual(2);
    for (const entry of value.evidence) expect(entry).toMatchObject({ text, messageIndex: 5 });
  });

  it.each([
    ["a cancelled operation is still selected", { mode: choice("control", modes), control_evidence: choice("f0", fragmentKeys) }],
    ["a selected operation has no evidence", { e1: choice("none", fragmentKeys) }],
    ["the second capability receives a refusal", { c1: { type: "refusal" } }],
    ["a mixed mode lacks independent cancellation evidence", {
      mode: choice("selected_with_control", modes), control_evidence: choice("none", fragmentKeys),
    }],
    ["an operational mode contradicts explicit cancellation evidence", { control_evidence: choice("f0", fragmentKeys) }],
  ] as const)("abstains when %s", async (_name, replacement) => {
    mockReply({ ...answers(), ...replacement });
    await expect(createDecisionsApiModel({ endpoint, model, apiKey }).select(selectorRequest())).resolves.toBeUndefined();
  });

  it("supports binary-only providers using independent mode and fragment judgments", async () => {
    const values: Record<string, unknown> = Object.fromEntries(modes.map(mode => ["m_" + mode, binary(mode === "selected")]));
    Object.assign(values, { c0: binary(true), c1: binary(true) });
    for (const [key, first, second] of [
      ["mode_evidence", true, false], ["control_evidence", false, false],
      ["e0", true, false], ["e1", false, true],
    ] as const) {
      values[key + "_f0"] = binary(first);
      values[key + "_f1"] = binary(second);
    }
    const fetchMock = mockReply(values);
    const result = await createDecisionsApiModel({ endpoint, model, apiKey, binaryOnly: true, maxQuestions: 15 }).select(selectorRequest());
    expect(result?.value).toMatchObject({ mode: "selected", capabilityIds: [compare, finance] });
    const body = await new Response(fetchMock.mock.calls[0]?.[1]?.body).json() as {
      questions: Record<string, { type: string; criteria: { true: string; false: string } }>;
    };
    for (const question of Object.values(body.questions)) {
      expect(question.type).toBe("noul");
      expect(typeof question.criteria.true).toBe("string");
      expect(typeof question.criteria.false).toBe("string");
    }
  });

  it.each([[false, 6], [true, 14]] as const)("abstains before sending an over-budget request (binaryOnly=%s)", async (binaryOnly, maxQuestions) => {
    const fetchMock = mockReply(answers());
    const decision = createDecisionsApiModel({ endpoint, model, apiKey, binaryOnly, maxQuestions });
    await expect(decision.select(selectorRequest())).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps a provider error body out of errors and out of the selection", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(new Response(apiKey, { status: 429 })));
    const selection = createDecisionsApiModel({ endpoint, model, apiKey }).select(selectorRequest());
    const value = await selection.catch((error: unknown) => {
      expect(String(error)).not.toContain(apiKey);
      return undefined;
    });
    expect(value).toBeUndefined();
  });
});

describe("native Gemini Decisions", () => {
  it("sends the full selection context and reads two independent decisions and native token usage", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      answers: answers(), usage: { total_input_tokens: 281, total_output_tokens: 0 },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const request = selectorRequest();
    const result = await createGeminiDecisionsModel({ apiKey }).select(request);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0] ?? [];
    expect(url instanceof Request ? url.url : url instanceof URL ? url.href : url).toBe("https://generativelanguage.googleapis.com/v1beta/decisions");
    const headers = new Headers(options?.headers);
    expect(options?.method).toBe("POST");
    expect(headers.get("x-goog-api-key")).toBe(apiKey);
    expect(headers.has("authorization")).toBe(false);
    const payload = await new Response(options?.body).json() as {
      model: string; input: string; questions: Record<string, { type: string; criteria: Record<string, string> }>;
    };
    expect(payload).not.toHaveProperty("state");
    expect(payload.model).toBe("gemini-decision-1");
    expect(JSON.parse(payload.input)).toMatchObject({
      routingInstructions: request.system, context: request.input, capabilities: request.capabilities,
    });
    expect(payload.questions["mode"]?.type).toBe("choice");
    expect(Object.keys(payload.questions["mode"]?.criteria ?? {}).sort()).toEqual([...modes].sort());
    for (const key of ["c0", "c1"]) {
      const question = payload.questions[key];
      expect(question?.type).toBe("noul");
      expect(Object.keys(question?.criteria ?? {}).sort()).toEqual(["false_description", "true_description"]);
      expect(question?.criteria["true_description"]).toMatch(/\S/u);
      expect(question?.criteria["false_description"]).toMatch(/\S/u);
    }
    expect(result).toMatchObject({
      provider: "generativelanguage.googleapis.com", model: "gemini-decision-1",
      value: { mode: "selected", capabilityIds: [compare, finance] }, usage: { inputTokens: 281, outputTokens: 0 },
    });
  });

  it("abstains before sending a request above the native 1,000-question limit", async () => {
    const request = selectorRequest();
    const capabilities = Array.from({ length: 499 }, (_, index) => ({
      detail: "summary" as const, id: capabilityId(`operation.${String(index)}`), description: "Synthetic operation",
      availability: "ready" as const, blockedBy: [],
    }));
    const fetchMock = mockReply({});
    await expect(createGeminiDecisionsModel({ apiKey, maxQuestions: 2000 }).select({ ...request, capabilities })).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
