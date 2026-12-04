import type { CapabilityDecisionModel } from "../contracts/capabilitySelection.js";
import type { ModelGateway, ModelRequest, ModelResult } from "../contracts/model.js";
import type { ModelContextProjection } from "../context/projectModelContext.js";
import type { CapabilitySelection } from "../interpreter/schemas.js";
import { observeRejection } from "./rejection.js";

// Only the initial capability.select request has this context and output contract.
function hasVisibleEvidence(selection: CapabilitySelection, context: ModelContextProjection): boolean {
  const { currentMessage, conversation } = context;
  const messages = [currentMessage, ...conversation.recentMessages];
  return selection.evidence.some(entry => entry.messageIndex === currentMessage.index) &&
    selection.evidence.every(entry => entry.text.trim().length > 0 &&
      messages.some(message => message.index === entry.messageIndex && message.content.includes(entry.text)));
}

export function withDecisionModels(traditional: ModelGateway, models: readonly CapabilityDecisionModel[]): ModelGateway {
  return {
    observeRejection(stage, rejection) { observeRejection(traditional, stage, rejection); },
    async invoke<T>(request: ModelRequest<T>): Promise<ModelResult<T>> {
      if (request.task !== "capability.select") return traditional.invoke(request);
      for (const model of models) {
        request.signal.throwIfAborted();
        let candidate;
        try {
          candidate = await model.select(request);
        } catch {
          request.signal.throwIfAborted();
          observeRejection(traditional, request.task, { rule: "DECISION_MODEL_FAILED" });
          continue;
        }
        request.signal.throwIfAborted();
        if (candidate === undefined) {
          observeRejection(traditional, request.task, { rule: "DECISION_MODEL_ABSTAINED" });
          continue;
        }
        const validated = await request.outputSchema.validate(candidate.value);
        if (validated.ok && hasVisibleEvidence(validated.value as CapabilitySelection, request.input as ModelContextProjection)) {
          request.signal.throwIfAborted();
          return { ...candidate, value: validated.value };
        }
        observeRejection(traditional, request.task, { rule: "DECISION_SELECTION_INVALID" });
      }
      request.signal.throwIfAborted();
      return traditional.invoke(request);
    },
  };
}
