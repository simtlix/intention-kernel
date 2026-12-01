import type { ModelGateway, ModelRejection, ModelRequest } from "../contracts/model.js";
import { z } from "zod";
import type { JsonSchema, RuntimeSchema, ValidationIssue, ValidationResult } from "../schema/runtimeSchema.js";

/** Diagnostics are best effort and must never interrupt the turn. */
export function observeRejection(gateway: ModelGateway, stage: string, rejection: ModelRejection): void {
  try { gateway.observeRejection?.(stage, rejection); } catch { /* Observer failure is isolated. */ }
}

export function observeInvalidSample(gateway: ModelGateway, stage: string, rule: string,
  issues: readonly (ValidationIssue & { readonly code?: string })[]): void {
  for (const issue of issues) {
    observeRejection(gateway, stage, { rule: issue.code ?? rule });
  }
}

const violationSchema = z.strictObject({
  target: z.string().trim().min(1).describe("The exact decision field or indexed item identified in the violations instructions."),
  rule: z.string().trim().min(1).describe("The particular review criterion the candidate fails."),
  reason: z.string().trim().min(1).describe("Explain why the cited evidence fails this criterion in this case. A verdict or repetition of the excerpt is insufficient."),
  evidence: z.string().trim().min(1).describe("Quote a literal excerpt, identifier or value from the reviewed input proving this failure."),
});
export type ReviewViolation = z.infer<typeof violationSchema>;

interface ReviewCriteria<T> {
  readonly describe: string;
  readonly targets: (review: T) => readonly string[];
  readonly optionalTargets?: (review: T) => readonly string[];
  readonly rejectedClaims?: (review: T) => readonly string[];
}

/** Include the contract in every object branch of the original provider schema. */
function projectViolations(schema: JsonSchema, instruction: string): JsonSchema {
  if (schema["type"] === "object") {
    return { ...schema, properties: { ...schema["properties"] as object, violations: {
      type: "array", description: instruction + " Provide all distinct violations for each target. Otherwise return an empty array.",
      items: z.toJSONSchema(violationSchema, { target: "openapi-3.0" }),
    } }, required: [...(Array.isArray(schema["required"]) ? schema["required"] as readonly string[] : []), "violations"] };
  }
  for (const keyword of ["anyOf", "oneOf"]) {
    const branches = schema[keyword];
    if (Array.isArray(branches)) {
      return { ...schema, [keyword]: branches.map((branch: unknown) =>
        branch !== null && typeof branch === "object" && !Array.isArray(branch)
          ? projectViolations(branch as JsonSchema, instruction) : branch) };
    }
  }
  return schema;
}

function containsExcerpt(value: unknown, excerpt: string): boolean {
  if (typeof value === "string") return value.includes(excerpt);
  if (typeof value === "number" || typeof value === "boolean") return String(value) === excerpt;
  return value !== null && typeof value === "object" && Object.values(value).some(item => containsExcerpt(item, excerpt));
}

function withReviewViolations<T>(request: ModelRequest<T>, criteria: ReviewCriteria<T>): RuntimeSchema<T & { violations: ReviewViolation[] }> {
  const original = request.outputSchema;
  const toJson = original.jsonSchema?.bind(original);
  const material = request.input && typeof request.input === "object" && "validationIssues" in request.input
    ? Object.fromEntries(Object.entries(request.input).filter(([key]) => key !== "validationIssues"))
    : request.input;
  return {
    vendor: original.vendor,
    ...(toJson === undefined ? {} : { jsonSchema: async () => projectViolations(await toJson(), criteria.describe) }),
    async validate(candidate) {
      const record = candidate && typeof candidate === "object" && !Array.isArray(candidate)
        ? candidate as Record<string, unknown> : undefined;
      const { violations: supplied, ...decision } = record ?? {};
      const validation = await original.validate(record === undefined ? candidate : decision);
      if (!validation.ok) return validation;
      const targets = criteria.targets(validation.value);
      const allowedTargets = [...targets, ...(criteria.optionalTargets?.(validation.value) ?? [])];
      const parsed = z.array(violationSchema).safeParse(supplied === undefined ? [] : supplied);
      if (!parsed.success) return { ok: false, issues: parsed.error.issues.map(issue =>
        ({ path: ["violations", ...issue.path.map(part => typeof part === "number" ? part : String(part))], message: issue.message })) };
      const issues: ValidationIssue[] = [];
      for (const target of targets) {
        if (!parsed.data.some(entry => entry.target === target)) issues.push({ path: ["violations"],
          message: `Review of ${target} requires its violated criterion, a particular reason and an excerpt of the evaluated input.` });
      }
      for (const [index, entry] of parsed.data.entries()) {
        if (!allowedTargets.includes(entry.target)) issues.push({ path: ["violations", index, "target"],
          message: `The review did not reject ${entry.target}. Valid targets: ${allowedTargets.join(", ")}.` });
        if (!containsExcerpt(material, entry.evidence)) issues.push({ path: ["violations", index, "evidence"],
          message: "The cited excerpt is absent from the evaluated input." });
        const insufficientReasons = [entry.target, entry.rule, entry.evidence, "unsupported", "violated",
          ...criteria.rejectedClaims?.(validation.value) ?? []];
        if (insufficientReasons.some(value => value.trim().toLowerCase() === entry.reason.toLowerCase())) {
          issues.push({ path: ["violations", index, "reason"], message: "Explain why the excerpt violates the named criterion." });
        }
      }
      return issues.length ? { ok: false, issues } : { ok: true, value: { ...validation.value, violations: parsed.data } };
    },
  };
}

/** Keep the reviewer's actual reasons and schema errors before the caller projects a bounded repair. */
export async function invokeValidatedReview<T>(gateway: ModelGateway, request: ModelRequest<T>,
  criteria: ReviewCriteria<T> = {
    describe: "For an unsupported verdict use target verdict.",
    targets: value => (value as { verdict?: string }).verdict === "unsupported" ? ["verdict"] : [],
  },
): Promise<ValidationResult<T & { violations: ReviewViolation[] }>> {
  const schema = withReviewViolations(request, criteria);
  const result = await gateway.invoke({ ...request, outputSchema: schema });
  const validation = await schema.validate(result.value);
  if (!validation.ok) {
    observeInvalidSample(gateway, request.task, "MODEL_OUTPUT_SCHEMA", validation.issues);
  } else {
    for (const target of criteria.targets(validation.value)) {
      observeRejection(gateway, request.task, { rule: "REVIEW_VIOLATION", target });
    }
  }
  return validation;
}
