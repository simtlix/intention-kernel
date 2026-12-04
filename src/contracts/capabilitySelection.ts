import type { ModelRequest, ModelResult } from "./model.js";

/** Host adapter for the initial capability shortlist. Return undefined to abstain. */
export interface CapabilityDecisionModel {
  /** Evaluate the projected request within its abort signal and return a candidate in its output schema. */
  select(request: ModelRequest<unknown>): Promise<ModelResult<unknown> | undefined>;
}

/** Choose the existing structured selector or try decision models in order before that selector. */
export type CapabilitySelectionStrategy =
  | { readonly mode: "traditional" }
  | { readonly mode: "decision"; readonly models: readonly CapabilityDecisionModel[] };
