import { defineSchema, type RuntimeSchema } from "intention-kernel";
import { z } from "zod";

/** Adapt a Zod schema to the provider-neutral Intention Kernel boundary. */
export function schemaFromZod<TSchema extends z.ZodType>(schema: TSchema): RuntimeSchema<z.output<TSchema>> {
  return defineSchema({
    vendor: "zod",
    validate: async (value) => {
      const parsed = await schema.safeParseAsync(value);
      return parsed.success
        ? { value: parsed.data }
        : { issues: parsed.error.issues.map((issue) => ({ message: issue.message, path: issue.path })) };
    },
    jsonSchema: () => z.toJSONSchema(schema),
  });
}
