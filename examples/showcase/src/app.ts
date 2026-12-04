import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import express, { type ErrorRequestHandler } from "express";
import { IntentionKernelError } from "intention-kernel";
import { z } from "zod";

import { MediaError } from "./media/store.js";
import type { ShowcaseRuntime } from "./runtime.js";
import { DOMAINS } from "./runtime.js";

const createSessionBody = z.strictObject({ domain: z.enum(DOMAINS) });
const uploadBody = z.strictObject({ name: z.string().trim().min(1).max(255), mimeType: z.string().min(1).max(80), data: z.string().min(1) });
const messageBody = z.strictObject({
  text: z.string().trim().max(10_000).default(""),
  turnId: z.string().trim().min(1).max(200).optional(),
  strategy: z.enum(["traditional", "decision"]).default("traditional"),
  attachmentIds: z.array(z.uuid()).max(3).refine(ids => new Set(ids).size === ids.length).optional(),
  selection: z.strictObject({ interactionId: z.string().min(1).max(300), optionId: z.string().min(1).max(300) }).optional(),
}).refine(body => Boolean(body.text || body.attachmentIds?.length || body.selection));

/** HTTP boundary used by the showcase E2E suite and example consumers. */
export function createApp(runtime: ShowcaseRuntime) {
  const app = express();
  app.disable("x-powered-by");
  app.post("/sessions/:id/attachments", express.json({ limit: "6mb" }), async (request, response) => {
    const body = uploadBody.safeParse(request.body);
    if (!body.success) return response.status(400).json({ error: { code: "INVALID_ATTACHMENT_REQUEST" } });
    const session = await runtime.getSession(request.params.id);
    if (session === null) return response.status(404).json({ error: { code: "SESSION_NOT_FOUND" } });
    const attachment = await runtime.media.upload(session.id, body.data);
    return response.status(201).json({ attachment });
  });
  app.use(express.json({ limit: "128kb" }));

  app.get("/health", async (_request, response) => {
    await runtime.pool.query("SELECT 1");
    response.json({ status: "ok", domains: DOMAINS });
  });

  app.post("/sessions", async (request, response) => {
    const parsed = createSessionBody.safeParse(request.body);
    if (!parsed.success) return response.status(400).json({ error: { code: "INVALID_SESSION_REQUEST" } });
    const session = await runtime.createSession(parsed.data.domain);
    return response.status(201).json({ session });
  });

  app.get("/sessions/:id", async (request, response) => {
    const id = request.params["id"];
    if (typeof id !== "string") return response.status(400).json({ error: { code: "INVALID_SESSION_ID" } });
    const session = await runtime.getSession(id);
    return session === null ? response.status(404).json({ error: { code: "SESSION_NOT_FOUND" } }) : response.json({ session });
  });

  app.post("/sessions/:id/messages", async (request, response) => {
    const id = request.params["id"];
    const parsed = messageBody.safeParse(request.body);
    if (typeof id !== "string" || !parsed.success) return response.status(400).json({ error: { code: "INVALID_MESSAGE_REQUEST" } });
    const session = await runtime.getSession(id);
    if (session === null) return response.status(404).json({ error: { code: "SESSION_NOT_FOUND" } });
    const { text, turnId, strategy, selection, attachmentIds } = parsed.data;
    const result = await runtime.runMessage(session, {
      turnId: turnId ?? randomUUID(), text, strategy,
      ...(selection ? { selection } : {}), ...(attachmentIds ? { attachmentIds } : {}),
    });
    return response.json({ result });
  });

  app.get("/sessions/:id/attachments/:attachmentId", async (request, response) => {
    const { id, attachmentId } = request.params;
    if (!z.uuid().safeParse(id).success || !z.uuid().safeParse(attachmentId).success) {
      return response.status(404).json({ error: { code: "ATTACHMENT_NOT_FOUND" } });
    }
    const image = await runtime.media.read(id, attachmentId);
    if (image === null) return response.status(404).json({ error: { code: "ATTACHMENT_NOT_FOUND" } });
    return response.set({ "Content-Type": image.mimeType, "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff" }).send(image.bytes);
  });

  app.get("/sessions/:id/trace", async (request, response) => {
    const id = request.params["id"];
    if (typeof id !== "string") return response.status(400).json({ error: { code: "INVALID_SESSION_ID" } });
    const session = await runtime.getSession(id);
    if (session === null) return response.status(404).json({ error: { code: "SESSION_NOT_FOUND" } });
    const trace = await runtime.getTrace(session);
    return response.json({ session, trace });
  });

  app.get("/sessions/:id/journey", async (request, response) => {
    const id = request.params["id"];
    if (typeof id !== "string") return response.status(400).json({ error: { code: "INVALID_SESSION_ID" } });
    const session = await runtime.getSession(id);
    if (session === null) return response.status(404).json({ error: { code: "SESSION_NOT_FOUND" } });
    const journey = await runtime.getJourney(session);
    return response.json({ journey });
  });

  const webDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "web");
  if (existsSync(webDirectory)) {
    app.use(express.static(webDirectory));
  }

  app.use((_request, response) => response.status(404).json({ error: { code: "ROUTE_NOT_FOUND" } }));

  const errorHandler: ErrorRequestHandler = (error: unknown, _request, response, next) => {
    if (response.headersSent) {
      next(error);
      return;
    }
    if (error instanceof MediaError) {
      response.status(error.status).json({ error: { code: error.code } });
      return;
    }
    if (error instanceof IntentionKernelError && error.code === "AGENT_FINGERPRINT_MISMATCH") {
      response.status(409).json({ error: { code: "SESSION_MANIFEST_CHANGED", message: "Start a new conversation to use the updated agent." } });
      return;
    }
    if (error instanceof IntentionKernelError) {
      response.status(error.retryable ? 503 : 422).json({ error: error.toJSON() });
      return;
    }
    if (typeof error === "object" && error !== null && "type" in error) {
      if (error.type === "entity.too.large" || error.type === "entity.parse.failed") {
        const tooLarge = error.type === "entity.too.large";
        response.status(tooLarge ? 413 : 400).json({ error: { code: tooLarge ? "REQUEST_TOO_LARGE" : "INVALID_JSON" } });
        return;
      }
    }
    response.status(500).json({ error: { code: "INTERNAL_ERROR", retryable: false } });
  };
  app.use(errorHandler);
  return app;
}
