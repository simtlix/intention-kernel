import { capabilityId, defineCapability, factType } from "intention-kernel";
import { z } from "zod";
import { newEvidenceId } from "../domains/shared.js";
import { schemaFromZod } from "../kernel/schemaAdapter.js";
import { MAX_ATTACHMENTS, MediaError, type MediaAttachment, type MediaStore, validatedAttachmentIds } from "./store.js";
import { createVisionInspector } from "./vision.js";

const host = z.object({ sessionId: z.uuid(), attachmentIds: z.array(z.uuid()).min(1).max(MAX_ATTACHMENTS) });
const gallery = z.strictObject({
  images: z.array(z.strictObject({
    id: z.uuid(), name: z.string(), mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]), url: z.string(),
  })).min(1).max(MAX_ATTACHMENTS),
  description: z.string().min(1),
});
const inspected = factType("media.inspection");
const inspectionInput = z.preprocess(value => value === undefined ? {} : value, z.strictObject({}));

export function createMediaCapability(options: {
  readonly store: MediaStore;
  readonly apiKey: string;
  readonly model: string;
  readonly provider?: "gemini" | "openrouter";
}) {
  const inspect = createVisionInspector(options);
  return defineCapability({
    id: capabilityId("media.inspect"), version: 1,
    description: "Inspect the actual image attachments on this turn. Describe, compare or answer a visual question about uploaded photos, screenshots or scanned documents in the user's language.",
    input: schemaFromZod(inspectionInput), output: schemaFromZod(gallery),
    requires: [], provides: [{ type: inspected, version: 1 }], invalidates: [{ type: inspected, version: 1 }], effect: "read",
    guidance: {
      whenToUse: ["The user supplies an image for inspection or asks about the visible content of the current attachments."],
      whenNotToUse: ["A question can be answered from catalog or conversation data and does not ask about uploaded images."],
      examples: ["¿Qué ves en estas imágenes?", "Describe the error in the attached screenshot.", "Compare these two photos."],
    },
    async execute(context) {
      const turn = host.safeParse(context.turn.hostContext);
      if (!turn.success) return { status: "failed", issue: {
        code: "MEDIA_ATTACHMENT_REQUIRED", message: "Attach a JPEG, PNG or WebP image to inspect.", retryable: false,
      } };
      try {
        const ids = validatedAttachmentIds(turn.data.attachmentIds);
        const attachments = await Promise.all(ids.map(id => options.store.read(turn.data.sessionId, id)));
        const images: MediaAttachment[] = [];
        const pixels: { mimeType: string; bytes: Buffer }[] = [];
        for (const attachment of attachments) {
          if (!attachment) throw new MediaError(404, "ATTACHMENT_NOT_FOUND");
          const { bytes, ...metadata } = attachment;
          images.push(metadata);
          pixels.push({ mimeType: metadata.mimeType, bytes });
        }
        context.signal.throwIfAborted();
        const description = await inspect(pixels, context.turn.currentMessage.content, context.signal);
        const output = { images, description };
        const evidence = newEvidenceId("media-inspection");
        return {
          status: "completed", output,
          facts: [{ type: inspected, version: 1, value: output, evidenceIds: [evidence], dependsOn: [] }],
          evidence: [{ id: evidence, source: "external", content: description, data: { attachmentIds: ids, model: options.model } }],
          artifacts: [{ id: `gallery:${evidence}`, kind: "image-gallery", data: output }],
          canonicalResponse: { message: description, claims: [{ text: description, evidenceIds: [evidence] }], required: true },
        };
      } catch (error) {
        if (context.signal.aborted) context.signal.throwIfAborted();
        if (error instanceof MediaError) return { status: "failed", issue: {
          code: error.code, message: "An attachment is unavailable for this session. Attach it again.", retryable: false,
        } };
        return { status: "failed", issue: {
          code: "MEDIA_INSPECTION_FAILED", message: "The images could not be inspected. Please try again.", retryable: true,
        } };
      }
    },
  });
}
