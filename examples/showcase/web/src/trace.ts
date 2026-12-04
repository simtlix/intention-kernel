import type { FactRecord, JourneyTurn, KernelEvent } from "./types";

export type TraceStage = "entry" | "context" | "interpret" | "plan" | "execute" | "learn" | "respond" | "commit";

const eventPresentation: Record<string, Readonly<{ title: string; stage: TraceStage; detail: string }>> = {
  "turn.started": { title: "Turn accepted", stage: "entry", detail: "The kernel opened an idempotent, correlated turn." },
  "context.built": { title: "Context projected", stage: "context", detail: "Durable history, known facts and pending work were bounded for the model." },
  "model.invoked": { title: "Model requested", stage: "interpret", detail: "A typed model task was sent through the configured provider adapter." },
  "model.completed": { title: "Model returned", stage: "interpret", detail: "The provider returned a schema-constrained result with timing and token usage." },
  "model.failed": { title: "Model failed", stage: "interpret", detail: "The model adapter rejected or could not complete the structured task." },
  "intention.interpreted": { title: "Intentions understood", stage: "interpret", detail: "The model proposed evidence-backed objectives without receiving execution authority." },
  "plan.created": { title: "Plan governed", stage: "plan", detail: "The kernel validated capability identity, input, facts, dependencies and policy." },
  "step.deferred": { title: "Step deferred", stage: "plan", detail: "Unsafe or incomplete work remains explicit instead of executing speculatively." },
  "step.started": { title: "Plan step started", stage: "execute", detail: "An authorized branch of the validated plan entered execution." },
  "capability.invoked": { title: "Capability invoked", stage: "execute", detail: "Typed domain code received facts, ports, cancellation and effect coordination." },
  "capability.event": { title: "Capability progress", stage: "execute", detail: "Domain code or a nested graph published sanitized causal progress." },
  "capability.completed": { title: "Capability completed", stage: "execute", detail: "The operation returned validated output, candidate facts and artifacts." },
  "capability.failed": { title: "Capability failed", stage: "execute", detail: "The operation returned a safe, structured domain issue." },
  "capability.skipped": { title: "Capability skipped", stage: "execute", detail: "A dependency or safety decision prevented execution." },
  "effect.recorded": { title: "Effect recorded", stage: "execute", detail: "An external write was protected by a durable idempotency receipt." },
  "facts.reduced": { title: "Knowledge reduced", stage: "learn", detail: "Candidate facts were validated, published and invalidated through lineage rules." },
  "interaction.requested": { title: "Input requested", stage: "learn", detail: "The active capability persisted a typed question for the next user turn." },
  "response.composed": { title: "Response grounded", stage: "respond", detail: "The final answer passed structural and semantic evidence checks." },
  "state.committed": { title: "State committed", stage: "commit", detail: "The result, checkpoint and event outbox were committed atomically." },
  "turn.completed": { title: "Objective advanced", stage: "commit", detail: "The turn closed with a durable result ready for the next message." },
  "turn.failed": { title: "Turn failed closed", stage: "commit", detail: "The runtime stopped safely and exposed a stable diagnostic code." },
};

export const stageMeta: Record<TraceStage, Readonly<{ index: string; label: string }>> = {
  entry: { index: "01", label: "Input" },
  context: { index: "02", label: "Memory" },
  interpret: { index: "03", label: "Interpret" },
  plan: { index: "04", label: "Govern" },
  execute: { index: "05", label: "Act" },
  learn: { index: "06", label: "Learn" },
  respond: { index: "07", label: "Ground" },
  commit: { index: "08", label: "Commit" },
};

export function presentation(event: KernelEvent) {
  const known = eventPresentation[event.type];
  const task = modelTask(event);
  if (known !== undefined && task?.startsWith("response.") === true) {
    return { ...known, stage: "respond" as const };
  }
  return known ?? {
    title: humanize(event.type),
    stage: event.type.startsWith("capability.") ? "execute" as const : "context" as const,
    detail: "A sanitized runtime event was published on this turn's causal trace.",
  };
}

export function modelTask(event: KernelEvent): string | null {
  if (event.type !== "model.invoked" && event.type !== "model.completed" && event.type !== "model.failed") return null;
  return readString(event.data, "task");
}

export function objectiveFor(turn: JourneyTurn | null, events: readonly KernelEvent[]): string {
  const interpreted = events.find((event) => event.type === "intention.interpreted");
  const intentions = readArray(interpreted?.data, "intentions");
  const objectives = intentions.flatMap((intention) => {
    if (typeof intention !== "object" || intention === null) return [];
    const objective: unknown = (intention as Record<string, unknown>)["objective"];
    return typeof objective === "string" ? [objective] : [];
  });
  if (objectives.length > 0) return objectives.join(" · ");
  return turn?.message ?? "Waiting for a message";
}

export function eventHighlights(event: KernelEvent): readonly Readonly<{ label: string; value: string; tone?: "good" | "warn" }>[] {
  const data = asRecord(event.data);
  if (event.type === "context.built") return compact([
    metric("Recent messages", data["recentMessages"]),
    metric("Confirmed facts", Array.isArray(data["facts"]) ? data["facts"].length : undefined),
    metric("Open agenda", data["agendaItems"]),
    textMetric("Interaction", data["activeInteraction"]),
  ]);
  if (event.type === "model.completed") return compact([
    textMetric("Task", data["task"]),
    textMetric("Model", data["model"]),
    textMetric("Provider", data["provider"]),
    metric("Duration", data["durationMs"], " ms"),
    metric("Input tokens", asRecord(data["usage"])["inputTokens"]),
    metric("Output tokens", asRecord(data["usage"])["outputTokens"]),
  ]);
  if (event.type === "intention.interpreted") return compact([
    metric("Objectives", readArray(event.data, "intentions").length),
    metric("Contradictions", readArray(event.data, "contradictions").length),
    ...readArray(event.data, "intentions").slice(0, 2).flatMap((item) => {
      const record = asRecord(item);
      return compact([textMetric("Resolution", record["resolution"]), textMetric("Capability", record["capabilityId"])]);
    }),
  ]);
  if (event.type === "plan.created") return compact([
    metric("Plan steps", readArray(event.data, "steps").length),
    textMetric("Response goal", data["responseGoal"]),
  ]);
  if (event.type.startsWith("capability.")) return compact([
    textMetric("Capability", data["capabilityId"]),
    textMetric("Status", data["status"]),
    textMetric("Domain event", data["name"]),
  ]);
  if (event.type === "facts.reduced") return compact([
    metric("Published", readArray(event.data, "published").length),
    metric("Invalidated", readArray(event.data, "invalidated").length),
    metric("Agenda", data["agendaItems"]),
    textMetric("Interaction", data["interaction"]),
  ]);
  if (event.type === "response.composed" || event.type === "turn.completed") return compact([
    textMetric("Status", data["status"] ?? data["responseStatus"]),
    textMetric("Grounded", data["grounded"], data["grounded"] === true ? "good" : "warn"),
    metric("Claims", data["claims"]),
  ]);
  return compact([
    textMetric("Category", event.category),
    textMetric("Step", event.stepId),
  ]);
}

export function factsVisibleAt(turn: JourneyTurn | null, events: readonly KernelEvent[], sequence: number): readonly FactRecord[] {
  if (turn === null) return [];
  const reductionSequence = events.find((event) => event.type === "facts.reduced")?.sequence ?? Number.POSITIVE_INFINITY;
  return turn.result.checkpoint.facts.filter((fact) => fact.producedBy.turnId !== turn.turnId || sequence >= reductionSequence);
}

export function progressAt(events: readonly KernelEvent[], sequence: number): number {
  if (events.length === 0) return 0;
  const index = events.findIndex((event) => event.sequence === sequence);
  return Math.max(4, Math.round((((index < 0 ? 0 : index) + 1) / events.length) * 100));
}

export function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function readArray(value: unknown, key: string): readonly unknown[] {
  const found = asRecord(value)[key];
  return Array.isArray(found) ? found : [];
}

export function readString(value: unknown, key: string): string | null {
  const found = asRecord(value)[key];
  return typeof found === "string" ? found : null;
}

function humanize(value: string): string {
  return value.replace(/[._-]/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function compact<T>(values: readonly (T | null)[]): T[] {
  return values.filter((value): value is T => value !== null);
}

function metric(label: string, value: unknown, suffix = ""): Readonly<{ label: string; value: string }> | null {
  return typeof value === "number" ? { label, value: `${String(value)}${suffix}` } : null;
}

function textMetric(label: string, value: unknown, tone?: "good" | "warn"): Readonly<{ label: string; value: string; tone?: "good" | "warn" }> | null {
  if (typeof value !== "string" && typeof value !== "boolean") return null;
  return { label, value: String(value), ...(tone === undefined ? {} : { tone }) };
}
