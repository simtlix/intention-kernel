import { GoogleGenAI } from "@google/genai";
import { ModelGatewayError, type ModelGateway, type ModelRequest, type ModelResult } from "intention-kernel";

export interface GeminiGatewayOptions {
  readonly apiKey: string;
  readonly defaultModel: string;
  readonly modelAliases?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
}

/** Structured-output Gemini adapter with model switching and sanitized failures. */
export class GeminiModelGateway implements ModelGateway {
  readonly #client: GoogleGenAI;
  readonly #defaultModel: string;
  readonly #modelAliases: Readonly<Record<string, string>>;
  readonly #timeoutMs: number;

  constructor(options: GeminiGatewayOptions) {
    if (options.apiKey.trim().length === 0) throw new Error("GEMINI_API_KEY_REQUIRED");
    if (options.defaultModel.trim().length === 0) throw new Error("GEMINI_MODEL_REQUIRED");
    this.#client = new GoogleGenAI({ apiKey: options.apiKey });
    this.#defaultModel = options.defaultModel;
    this.#modelAliases = Object.freeze({ ...(options.modelAliases ?? {}) });
    this.#timeoutMs = options.timeoutMs ?? 45_000;
  }

  async invoke<T>(request: ModelRequest<T>): Promise<ModelResult<T>> {
    const model = request.model === undefined
      ? this.#defaultModel
      : this.#modelAliases[request.model] ?? request.model;
    const responseSchema = await request.outputSchema.jsonSchema?.();
    if (responseSchema === undefined) {
      throw new ModelGatewayError({
        code: "MODEL_SCHEMA_UNAVAILABLE",
        message: "Gemini structured output requires a JSON Schema projection.",
        retryable: false,
        context: { task: request.task },
      });
    }
    const startedAt = performance.now();
    const timeout = AbortSignal.timeout(this.#timeoutMs);
    const signal = AbortSignal.any([request.signal, timeout]);
    try {
      const response = await this.#client.models.generateContent({
        model,
        contents: JSON.stringify({
          task: request.task,
          input: request.input,
          capabilities: request.capabilities,
        }),
        config: {
          systemInstruction: request.system,
          temperature: request.task.startsWith("response.compose") ? 0.1 : 0,
          maxOutputTokens: 4_096,
          responseMimeType: "application/json",
          responseJsonSchema: responseSchema,
          abortSignal: signal,
        },
      });
      const text = response.text;
      if (typeof text !== "string" || text.trim().length === 0) {
        throw new ModelGatewayError({
          code: "MODEL_EMPTY_RESPONSE",
          message: "Gemini returned no structured response.",
          retryable: true,
          context: { task: request.task, model },
        });
      }
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch (error) {
        throw new ModelGatewayError({
          code: "MODEL_JSON_INVALID",
          message: "Gemini returned malformed JSON.",
          retryable: false,
          context: { task: request.task, model },
          cause: error,
        });
      }
      return {
        value: value as T,
        provider: "gemini",
        model: response.modelVersion ?? model,
        usage: {
          ...(response.usageMetadata?.promptTokenCount === undefined
            ? {}
            : { inputTokens: response.usageMetadata.promptTokenCount }),
          ...(response.usageMetadata?.candidatesTokenCount === undefined
            ? {}
            : { outputTokens: response.usageMetadata.candidatesTokenCount }),
        },
        durationMs: Math.round(performance.now() - startedAt),
      };
    } catch (error) {
      if (error instanceof ModelGatewayError) throw error;
      const status = externalStatus(error);
      throw new ModelGatewayError({
        code: signal.aborted ? "MODEL_REQUEST_ABORTED" : "MODEL_PROVIDER_FAILURE",
        message: signal.aborted ? "The Gemini request was cancelled or timed out." : "Gemini could not complete the structured request.",
        retryable: signal.aborted || status === 429 || (status !== null && status >= 500),
        context: { task: request.task, model, ...(status === null ? {} : { status }) },
        cause: error,
      });
    }
  }
}

function externalStatus(error: unknown): number | null {
  if (typeof error !== "object" || error === null) return null;
  const status = (error as { readonly status?: unknown }).status;
  return typeof status === "number" && Number.isInteger(status) ? status : null;
}
