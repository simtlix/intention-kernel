import {
  evidenceId,
  interactionId,
  type CapabilityExecutionContext,
  type CapabilityId,
  type EvidenceId,
  type FactRecord,
  type FactType,
  type Interaction,
} from "intention-kernel";
import { randomUUID } from "node:crypto";

export function factValue<T>(facts: readonly FactRecord[], type: FactType, guard?: (value: unknown) => value is T): T | undefined {
  const value = facts.find((fact) => fact.type === type)?.value;
  if (guard !== undefined && !guard(value)) return undefined;
  return value as T | undefined;
}

export function requireFact<T>(facts: readonly FactRecord[], type: FactType, guard?: (value: unknown) => value is T): T {
  const value = factValue(facts, type, guard);
  if (value === undefined) throw new Error(`MISSING_CONFIRMED_FACT:${type}`);
  return value;
}

export function requirePort<T>(context: CapabilityExecutionContext, name: string, guard?: (value: unknown) => value is T): T {
  const port = context.ports[name];
  if (port === undefined || (guard !== undefined && !guard(port))) throw new Error(`MISSING_DOMAIN_PORT:${name}`);
  return port as T;
}

export function newEvidenceId(scope: string): EvidenceId {
  return evidenceId(`${scope}:${randomUUID()}`);
}

export function catalogChoice(
  context: CapabilityExecutionContext,
  choices: readonly { id: string; name: string }[],
  target: CapabilityId,
  selectedFact: FactType,
  goal: string,
): { interaction?: Interaction | null } {
  if (choices.length === 0) {
    return context.turn.interaction?.capabilityId === context.execution.capabilityId ? { interaction: null } : {};
  }
  const interaction: Interaction = {
    id: interactionId(randomUUID()),
    kind: "choice",
    mode: "optional",
    capabilityId: context.execution.capabilityId,
    goal,
    requestedFacts: [selectedFact],
    options: choices.map(({ id, name }) => ({ id, label: name, value: id, targetCapabilityId: target })),
  };
  return { interaction };
}

export function resolveCatalogItem<T extends { id: string }>(
  candidates: readonly T[], position: number | null, itemId: string | null, context?: CapabilityExecutionContext,
): T | null {
  const answer = context?.turn.interactionAnswer;
  const menu = context?.turn.interaction;
  if (menu?.kind === "choice" && answer?.interactionId === menu.id) {
    const option = menu.options?.find((item) =>
      item.targetCapabilityId === context?.execution.capabilityId && item.value === answer.value);
    position = null;
    itemId = option?.id ?? null;
  }
  if (position !== null) return itemId === null ? candidates[position - 1] ?? null : null;
  const matches = candidates.filter((item) => item.id === itemId);
  return matches.length === 1 ? matches[0] ?? null : null;
}

export function normalize(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

export function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}
