import { z } from "zod";

const environmentSchema = z.object({
  DATABASE_URL: z.url(),
  SHOWCASE_MODEL_PROVIDER: z.enum(["gemini", "openrouter"]).default("gemini"),
  GEMINI_API_KEY: z.string().trim().default(""),
  GEMINI_MODEL: z.string().trim().default(""),
  OPENROUTER_API_KEY: z.string().trim().default(""),
  OPENROUTER_CHAT_MODEL: z.string().trim().min(1).default("openrouter/free"),
  OPENROUTER_DECISION_MODEL: z.string().trim().min(1).default("perplexity/pplx-decider-v1.3:free"),
  PORT: z.coerce.number().int().min(1).max(65_535),
}).superRefine((value, context) => {
  const required = value.SHOWCASE_MODEL_PROVIDER === "gemini"
    ? ["GEMINI_API_KEY", "GEMINI_MODEL"] as const : ["OPENROUTER_API_KEY"] as const;
  for (const key of required) {
    if (!value[key]) context.addIssue({ code: "custom", path: [key], message: "Required for configured model provider" });
  }
});

export interface AppConfig {
  readonly databaseUrl: string;
  readonly modelProvider: "gemini" | "openrouter";
  readonly chatModel: string;
  readonly openRouterApiKey: string;
  readonly openRouterDecisionModel: string;
  readonly geminiApiKey: string;
  readonly geminiModel: string;
  readonly port: number;
  readonly diagnostics: Readonly<{ databaseConfigured: boolean; geminiConfigured: boolean }>;
}

export function loadConfig(environment: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = environmentSchema.safeParse(environment);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? "environment")))];
    throw new Error(`INVALID_ENVIRONMENT:${fields.join(",")}`);
  }
  return Object.freeze({
    databaseUrl: parsed.data.DATABASE_URL,
    modelProvider: parsed.data.SHOWCASE_MODEL_PROVIDER,
    chatModel: parsed.data.SHOWCASE_MODEL_PROVIDER === "gemini" ? parsed.data.GEMINI_MODEL : parsed.data.OPENROUTER_CHAT_MODEL,
    openRouterApiKey: parsed.data.OPENROUTER_API_KEY,
    openRouterDecisionModel: parsed.data.OPENROUTER_DECISION_MODEL,
    geminiApiKey: parsed.data.GEMINI_API_KEY,
    geminiModel: parsed.data.GEMINI_MODEL,
    port: parsed.data.PORT,
    diagnostics: Object.freeze({ databaseConfigured: true, geminiConfigured: Boolean(parsed.data.GEMINI_API_KEY) }),
  });
}
