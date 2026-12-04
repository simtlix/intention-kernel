import type { CapabilityDecisionModel } from "../contracts/capabilitySelection.js";
import type { ModelRequest, ModelUsage } from "../contracts/model.js";
import type { CapabilitySelection } from "../interpreter/schemas.js";

/** Connection and certainty settings for a typed Decisions HTTP endpoint. */
export interface DecisionsApiModelOptions {
  /** Complete URL for the provider's Decisions POST endpoint. */
  readonly endpoint: string;
  /** Decision model ID understood by that endpoint. */
  readonly model: string;
  /** Bearer credential for the configured endpoint. */
  readonly apiKey: string;
  /** Minimum probability for a decision, including a confident exclusion. Defaults to 0.8. */
  readonly minConfidence?: number;
  /** Timeout for one attempt in milliseconds. Defaults to 5000. */
  readonly timeoutMs?: number;
  /** Encode choices as independent yes/no questions for binary-only models. */
  readonly binaryOnly?: boolean;
  /** Maximum named questions per attempt, across all capabilities and evidence. Defaults to 128. */
  readonly maxQuestions?: number;
}

/** Google Gemini Developer API settings for capability selection. */
export interface GeminiDecisionsModelOptions extends Pick<DecisionsApiModelOptions, "minConfidence" | "timeoutMs" | "maxQuestions"> {
  /** Gemini Developer API credential sent to Google's Decisions endpoint. */
  readonly apiKey: string;
  /** Native Gemini decision model identifier. Defaults to gemini-decision-1. */
  readonly model?: string;
}

type DecisionsProtocol = "state" | "gemini";

const modes = {
  selected: "Expose one or more plausible capability contracts, including the owner of an ordinary interaction answer.",
  selected_with_control: "The user explicitly abandons active work and also requests an independent operation or policy-required continuation.",
  control: "Explicit abandonment of active work without an additional supported operation.",
  conversational: "Conversation, acknowledgement, unbound isolated value, or pure progression continuation without a new operation.",
  no_match: "An operational request for which no registered capability is plausible.",
} satisfies Record<CapabilitySelection["mode"], string>;

type DecisionQuestion = {
  type: "choice" | "noul";
  instructions: string;
  criteria?: Record<string, string>;
};
type Questions = Record<string, DecisionQuestion>;
type Answers = Record<string, unknown>;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function probability(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function currentMessage(input: unknown, maxFragments: number) {
  const message = record(input) ? input["currentMessage"] : undefined;
  if (!record(message)) return undefined;
  const content = message["content"];
  const index = message["index"];
  if (typeof content !== "string" || typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) return undefined;
  const fragments: string[] = [];
  for (const [part] of content.matchAll(/[^,;.!?…\r\n]+[,;.!?…]*|[,;.!?…]+/gu)) {
    const text = part.trim();
    if (!text) continue;
    if (fragments.length >= maxFragments) return undefined;
    fragments.push(text);
  }
  return fragments.length ? { index, fragments } : undefined;
}

function binaryQuestion(instructions: string, criterion: string, protocol: DecisionsProtocol): DecisionQuestion {
  const negative = "The current message in context does not satisfy this criterion.";
  const criteria = protocol === "gemini" ? { true_description: criterion, false_description: negative } : { true: criterion, false: negative };
  return { type: "noul", instructions, criteria };
}

function decisionQuestions(request: ModelRequest<unknown>, fragments: readonly string[], binaryOnly: boolean, protocol: DecisionsProtocol) {
  const questions: Questions = {};
  const quotes = Object.fromEntries(fragments.map((text, index) => [`f${String(index)}`, text]));
  const addChoice = (key: string, instructions: string, criteria: Record<string, string>, evidence = false) => {
    if (binaryOnly) {
      for (const [option, description] of Object.entries(criteria)) {
        questions[`${key}_${option}`] = binaryQuestion(instructions, evidence
          ? `This exact excerpt directly supports the requested judgement: ${JSON.stringify(description)}`
          : description, protocol);
      }
    } else {
      questions[key] = {
        type: "choice", instructions, criteria: evidence ? { ...criteria, none: "No excerpt directly supports this judgement." } : criteria,
      };
    }
  };
  addChoice(binaryOnly ? "m" : "mode", "Classify the current user turn under the supplied routing instructions.", modes);
  addChoice("mode_evidence", "Identify the current excerpt that best supports the overall routing mode.", quotes, true);
  addChoice("control_evidence", "Identify the excerpt explicitly asking to abandon an active objective or agenda item. Declining an ordinary interaction alone does not establish this.", quotes, true);
  for (const [index, capability] of request.capabilities.entries()) {
    const label = `${capability.id} (${capability.description})`;
    questions[`c${String(index)}`] = binaryQuestion(`Does interpretation require the contract for ${label}?`,
      "This is a plausible current objective or the owner of a current interaction answer. Blocked capabilities can be relevant. A mere cancellation target, historical mention or prerequisite does not qualify.", protocol);
    addChoice(`e${String(index)}`, `Identify the current excerpt supporting an affirmative request for ${label} or an answer grounded in its active interaction. In a turn that abandons work, the excerpt must independently support performing or continuing this operation in addition to cancellation. Naming only the cancellation target is insufficient.`, quotes, true);
  }
  return questions;
}

function readAnswers(raw: unknown, questions: Questions) {
  if (!record(raw)) return undefined;
  const decisions = new Map<string, { label: string; probability: number }>();
  for (const [key, question] of Object.entries(questions)) {
    const answer = raw[key];
    if (!record(answer) || answer["type"] !== question.type) return undefined;
    if (question.type === "noul") {
      const yes = answer["noul"];
      if (!probability(yes)) return undefined;
      decisions.set(key, { label: "yes", probability: yes });
      continue;
    }
    const label = answer["choice"];
    const distribution = answer["probabilities"];
    if (typeof label !== "string" || !record(distribution) || !question.criteria || !Object.hasOwn(question.criteria, label)) return undefined;
    const labels = Object.keys(question.criteria);
    const scores = labels.map(option => distribution[option]);
    const winner = distribution[label];
    if (!probability(winner) || Object.keys(distribution).length !== labels.length || !scores.every(probability) || Math.max(...scores) !== winner) return undefined;
    // Some providers round to two decimal places. Each displayed value must still
    // admit an underlying probability such that the entire distribution sums to one.
    const low = scores.reduce((sum, p) => sum + Math.max(0, p - 0.005), 0);
    const high = scores.reduce((sum, p) => sum + Math.min(1, p + 0.005), 0);
    if (low > 1 + 1e-10 || high < 1 - 1e-10) return undefined;
    decisions.set(key, { label, probability: winner });
  }
  return decisions;
}

function classify(answers: Answers, questions: Questions, message: NonNullable<ReturnType<typeof currentMessage>>,
  request: ModelRequest<unknown>, minimum: number, binaryOnly: boolean): CapabilitySelection | undefined {
  const decisions = readAnswers(answers, questions);
  if (!decisions) return undefined;
  // Apply the same certainty requirement to a positive and a negative decision.
  const binary = (key: string) => {
    const p = decisions.get(key)?.probability;
    if (p === undefined) return undefined;
    if (p >= minimum) return true;
    return 1 - p >= minimum ? false : undefined;
  };
  const choice = (key: string, options: string[], allowNone: boolean) => {
    if (!binaryOnly) {
      const answer = decisions.get(key);
      return answer && answer.probability >= minimum ? answer.label : undefined;
    }
    const positives: string[] = [];
    for (const option of options) {
      const yes = binary(`${key}_${option}`);
      if (yes === undefined) return undefined;
      if (yes) positives.push(option);
    }
    if (!positives.length && allowNone) return "none";
    return positives.length === 1 ? positives[0] : undefined;
  };
  const mode = choice(binaryOnly ? "m" : "mode", Object.keys(modes), false);
  if (mode === undefined || !Object.hasOwn(modes, mode)) return undefined;
  const evidence: CapabilitySelection["evidence"][number][] = [];
  const references = message.fragments.map((_, i) => `f${String(i)}`);
  const quote = (key: string, meaning: string) => {
    const label = choice(key, references, true);
    if (label === undefined || label === "none") return undefined;
    const text = message.fragments[references.indexOf(label)];
    if (text !== undefined) evidence.push({ text, messageIndex: message.index, meaning });
    return text;
  };
  const confirmedMode = mode as CapabilitySelection["mode"];
  if (!quote("mode_evidence", modes[confirmedMode])) return undefined;
  const control = confirmedMode === "control" || confirmedMode === "selected_with_control";
  if (control) {
    if (!quote("control_evidence", "Explicit request to abandon active work.")) return undefined;
  } else {
    const conflicting = binaryOnly
      ? references.some(ref => binary(`control_evidence_${ref}`) === true)
      : choice("control_evidence", references, true);
    if (conflicting && conflicting !== "none") return undefined;
  }
  const capabilityIds: CapabilitySelection["capabilityIds"][number][] = [];
  for (const [index, capability] of request.capabilities.entries()) {
    const include = binary(`c${String(index)}`);
    if (include === undefined) return undefined;
    if (!include) continue;
    const operation = quote(`e${String(index)}`, `Supports exposing ${capability.id}: ${capability.description}`);
    if (!operation) return undefined;
    capabilityIds.push(capability.id);
  }
  if ((confirmedMode === "selected" || confirmedMode === "selected_with_control") !== (capabilityIds.length > 0)) return undefined;
  return { mode: confirmedMode, capabilityIds, evidence,
    rationale: [modes[confirmedMode], ...capabilityIds.map(id => `Evidence supports exposing ${id}.`)].join(" ") };
}

function readUsage(raw: unknown, protocol: DecisionsProtocol): ModelUsage | undefined {
  if (!record(raw)) return undefined;
  const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  const input = raw[protocol === "gemini" ? "total_input_tokens" : "input_tokens"];
  const output = raw[protocol === "gemini" ? "total_output_tokens" : "output_tokens"];
  if (!count(input) && !count(output)) return undefined;
  return { ...(count(input) ? { inputTokens: input } : {}), ...(count(output) ? { outputTokens: output } : {}) };
}

/** Adapt a typed Decisions endpoint to the kernel's initial shortlist contract. */
export function createDecisionsApiModel(options: DecisionsApiModelOptions): CapabilityDecisionModel {
  return createHttpDecisionModel(options, "state");
}

/** Use the native Gemini Decisions API for the kernel's initial capability shortlist. */
export function createGeminiDecisionsModel(options: GeminiDecisionsModelOptions): CapabilityDecisionModel {
  return createHttpDecisionModel({
    ...options,
    endpoint: "https://generativelanguage.googleapis.com/v1beta/decisions",
    model: options.model ?? "gemini-decision-1",
    binaryOnly: false,
  }, "gemini");
}

function createHttpDecisionModel(options: DecisionsApiModelOptions, protocol: DecisionsProtocol): CapabilityDecisionModel {
  const { endpoint, model, apiKey, minConfidence = 0.8, timeoutMs = 5000, binaryOnly = false, maxQuestions = 128 } = options;
  if (!URL.canParse(endpoint) || !apiKey.trim() || !model.trim()) throw new Error("A Decisions endpoint, model and API key are required.");
  const url = new URL(endpoint);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw new Error("Invalid Decisions endpoint.");
  if (!probability(minConfidence) || minConfidence <= 0.5) throw new Error("Decisions minConfidence must be greater than 0.5 and at most 1.");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) throw new Error("Invalid Decisions timeout.");
  if (!Number.isSafeInteger(maxQuestions) || maxQuestions <= 0) throw new Error("Invalid Decisions question budget.");
  const questionLimit = protocol === "gemini" ? Math.min(maxQuestions, 1_000) : maxQuestions;
  const authHeader: Record<string, string> = protocol === "gemini" ? { "x-goog-api-key": apiKey } : { Authorization: `Bearer ${apiKey}` };
  const inputField = protocol === "gemini" ? "input" : "state";
  return {
    async select(request) {
      request.signal.throwIfAborted();
      if (request.task !== "capability.select" || request.capabilities.some(capability => capability.detail !== "summary")) return undefined;
      const count = request.capabilities.length;
      // Binary-only providers need one question per evidence alternative; ordinary choices allow 255 options including "none".
      if (!binaryOnly && 3 + 2 * count > questionLimit) return undefined;
      const maxFragments = binaryOnly ? Math.floor((questionLimit - 5 - count) / (2 + count)) : 254;
      if (maxFragments < 1) return undefined;
      const message = currentMessage(request.input, maxFragments);
      if (!message) return undefined;
      const questions = decisionQuestions(request, message.fragments, binaryOnly, protocol);
      const state = JSON.stringify({ routingInstructions: request.system, context: request.input, capabilities: request.capabilities });
      const started = performance.now();
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(timeoutMs)]);
      let response: Response;
      let body: unknown;
      try {
        response = await fetch(url, { method: "POST", redirect: "error", signal,
          headers: { ...authHeader, "Content-Type": "application/json" },
          body: JSON.stringify({ model, [inputField]: state, questions }) });
        if (response.ok) body = await response.json();
      } catch {
        request.signal.throwIfAborted();
        throw new Error(signal.aborted ? "Decisions request timed out." : "Decisions request failed.");
      }
      request.signal.throwIfAborted();
      if (!response.ok) throw new Error(`Decisions endpoint returned HTTP ${String(response.status)}.`);
      if (!record(body) || !record(body["answers"])) return undefined;
      const value = classify(body["answers"], questions, message, request, minConfidence, binaryOnly);
      if (!value) return undefined;
      const validation = await request.outputSchema.validate(value);
      if (!validation.ok || signal.aborted) {
        request.signal.throwIfAborted();
        return undefined;
      }
      const usage = readUsage(body["usage"], protocol);
      return {
        value: validation.value, provider: typeof body["provider"] === "string" && body["provider"] ? body["provider"] : url.hostname,
        model: typeof body["model"] === "string" && body["model"] ? body["model"] : model, durationMs: performance.now() - started,
        ...(usage === undefined ? {} : { usage }),
      };
    },
  };
}
