import { ModelGatewayError, type ModelGateway, type ModelRequest, type ModelResult } from "intention-kernel";

export interface OpenRouterGatewayOptions {
  readonly apiKey: string;
  readonly defaultModel: string;
  readonly timeoutMs?: number;
}

interface Completion {
  readonly model?: string;
  readonly provider?: string;
  readonly choices?: readonly {
    readonly finish_reason?: string;
    readonly message?: { readonly content?: string | null; readonly refusal?: string | null };
  }[];
  readonly error?: { readonly code?: number };
  readonly usage?: { readonly prompt_tokens?: number; readonly completion_tokens?: number };
}

/** OpenRouter's structured chat gateway for interpretation, the traditional selector and composition. */
export class OpenRouterModelGateway implements ModelGateway {
  readonly #apiKey: string;
  readonly #defaultModel: string;
  readonly #timeoutMs: number;

  constructor(options: OpenRouterGatewayOptions) {
    if (!options.apiKey.trim()) throw new Error("OPENROUTER_API_KEY_REQUIRED");
    if (!options.defaultModel.trim()) throw new Error("OPENROUTER_CHAT_MODEL_REQUIRED");
    this.#apiKey = options.apiKey;
    this.#defaultModel = options.defaultModel;
    this.#timeoutMs = options.timeoutMs ?? 60_000;
  }

  async invoke<T>(request: ModelRequest<T>): Promise<ModelResult<T>> {
    const model = request.model ?? this.#defaultModel;
    const context = { task: request.task, model };
    const schema = await request.outputSchema.jsonSchema?.();
    if (schema === undefined) {
      throw new ModelGatewayError({ code: "MODEL_SCHEMA_UNAVAILABLE", message: "The task requires a JSON Schema projection.", retryable: false, context });
    }
    const started = performance.now();
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(this.#timeoutMs)]);
    try {
      signal.throwIfAborted();
      const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST", redirect: "error", signal,
        headers: { Authorization: `Bearer ${this.#apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: `${request.system}\nReturn one JSON object matching this schema:\n${JSON.stringify(schema)}` },
            { role: "user", content: JSON.stringify({ task: request.task, input: request.input, capabilities: request.capabilities }) },
          ],
          // Kernel schemas contain optional properties. Their runtime validators handle semantic and structural repairs.
          response_format: { type: "json_schema", json_schema: { name: "kernel_output", schema, strict: false } },
          provider: { require_parameters: true },
          max_tokens: 4096,
        }),
      });
      if (!response.ok) throw providerError(response.status, context);
      const completion = await response.json() as Completion | null;
      if (completion?.error) throw providerError(completion.error.code ?? 502, context);
      const choice = completion?.choices?.[0];
      if (choice?.message?.refusal || choice?.finish_reason === "content_filter") {
        throw new ModelGatewayError({ code: "MODEL_PROVIDER_REFUSAL", message: "The model declined this task.", retryable: false, context });
      }
      const content = choice?.message?.content;
      if (typeof content !== "string" || !content.trim()) {
        throw new ModelGatewayError({ code: "MODEL_EMPTY_RESPONSE", message: "The model returned no structured response.", retryable: true, context });
      }
      let value: unknown;
      try { value = JSON.parse(content); } catch {
        throw new ModelGatewayError({ code: "MODEL_JSON_INVALID", message: "The model returned malformed JSON.", retryable: false, context });
      }
      return {
        value: value as T,
        provider: completion?.provider ?? "openrouter",
        model: completion?.model ?? model,
        usage: {
          ...(completion?.usage?.prompt_tokens === undefined ? {} : { inputTokens: completion.usage.prompt_tokens }),
          ...(completion?.usage?.completion_tokens === undefined ? {} : { outputTokens: completion.usage.completion_tokens }),
        },
        durationMs: Math.round(performance.now() - started),
      };
    } catch (error) {
      if (error instanceof ModelGatewayError) throw error;
      if (signal.aborted) {
        throw new ModelGatewayError({ code: "MODEL_REQUEST_ABORTED", message: "The model request was cancelled or timed out.", retryable: true, context });
      }
      throw providerError(502, context);
    }
  }
}

function providerError(status: number, context: { task: string; model: string }): ModelGatewayError {
  return new ModelGatewayError({
    code: "MODEL_PROVIDER_FAILURE",
    message: "OpenRouter could not complete the structured request.",
    retryable: status === 408 || status === 429 || status >= 500,
    context: { ...context, status },
  });
}
