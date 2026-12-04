import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { KernelEvent, TurnResult } from "intention-kernel";

import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import type { MediaAttachment } from "../src/media/store.js";
import { createShowcaseRuntime, type JourneyView, type SessionRecord } from "../src/runtime.js";

// Exercise the real HTTP adapters while replacing only the remote provider transports.
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aT6sAAAAASUVORK5CYII=";
const caption = "La imagen contiene un solo píxel.";
const question = "¿Qué ves en la imagen?";
const searchText = "Find laptops up to $1,500 and compare the first two.";
const unspecifiedProduct = "Select a product for me.";
const chatModel = "fixture/structured";
const decisionModel = "fixture/decider";
const config = loadConfig({ DATABASE_URL: process.env["DATABASE_URL"], PORT: "3000", SHOWCASE_MODEL_PROVIDER: "openrouter",
  OPENROUTER_API_KEY: "local-fixture", OPENROUTER_CHAT_MODEL: chatModel, OPENROUTER_DECISION_MODEL: decisionModel });
const http = globalThis.fetch;
const seenImages: string[] = [];
const runtime = await createShowcaseRuntime(config);
const server = createServer(createApp(runtime)).listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert(address && typeof address === "object");
const origin = `http://127.0.0.1:${String(address.port)}`;
globalThis.fetch = async (url, init) => {
  const request = new Request(url, init);
  const endpoint = request.url;
  const body = await request.json() as {
    model: string;
    messages: { content: string | { type: string; image_url?: { url: string }; text?: string }[] }[];
    state: string; questions: Record<string, { type: string; criteria: Record<string, string> }>;
  };
  if (endpoint === "https://openrouter.ai/api/alpha/decisions") {
    assert.equal(body.model, decisionModel);
    const state = JSON.parse(body.state) as { context: Context; capabilities: { id: string }[] };
    const selected = state.capabilities.findIndex(cap => cap.id === routes(state.context)[0]);
    assert(selected >= 0);
    const answers: Record<string, unknown> = {};
    for (const [name, q] of Object.entries(body.questions)) {
      if (q.type === "noul") {
        answers[name] = { type: q.type, noul: Number(name === `c${String(selected)}`) };
      } else {
        const choice = name === "mode" ? "selected" : name === "mode_evidence" || name === `e${String(selected)}` ? "f0" : "none";
        const probabilities = Object.fromEntries(Object.keys(q.criteria).map(key => [key, Number(key === choice)]));
        answers[name] = { type: q.type, choice, probabilities };
      }
    }
    return Response.json({ model: decisionModel, provider: "fixture", answers });
  }
  assert.equal(endpoint, "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(body.model, chatModel);
  const content = body.messages[1]?.content;
  assert(content);
  let output: string;
  if (typeof content === "string") {
    assert(!content.includes(png));
    const { task, input } = JSON.parse(content) as { task: string; input: ChatInput };
    output = JSON.stringify(chatAnswer(task, input));
  } else {
    assert(content.some(part => part.text?.includes(question)));
    for (const part of content) if (part.image_url) seenImages.push(part.image_url.url);
    output = caption;
  }
  return Response.json({ model: chatModel, provider: "fixture", choices: [{ message: { content: output } }] });
};

interface Context { currentMessage: { content: string; index: number }; interactionSelection?: { interactionId: string; optionId: string } }
interface ChatInput extends Context {
  context: Context;
  completed: { evidenceIds: string[] }[];
  evidence: { id: string; content: string }[];
  response: { claims: unknown[] };
}
function routes(context: Context) {
  const text = context.currentMessage.content;
  if (context.interactionSelection || text === unspecifiedProduct) return ["commerce.select-product"];
  if (text === searchText) return ["commerce.search-products", "commerce.compare-products"];
  return [text.includes(question) ? "media.inspect" : "commerce.search-products"];
}
function chatAnswer(task: string, input: ChatInput): unknown {
  if (task === "response.compose") {
    const completedEvidence = input.completed.flatMap(work => work.evidenceIds);
    const evidence = input.evidence.find(item => completedEvidence.includes(item.id));
    assert(evidence);
    return { parts: [{ text: evidence.content, evidenceIds: [evidence.id] }] };
  }
  if (task === "response.grounding-review") return { verdict: "supported", continuityVerdict: "supported", decisionVerdict: "supported",
    unsupportedClaims: [], approvedClaimIndexes: input.response.claims.map((_, i) => i) };
  if (task === "capability-selection.choice-review") {
    assert.equal(input.context.currentMessage.content, unspecifiedProduct);
    return { meaning: "operation_request", operationCapabilityIds: ["commerce.select-product"], rationale: "The user requests selection without naming a product." };
  }
  assert(task === "capability.select" || task === "turn.interpret" || task === "turn.interpret.repair", `Unexpected model task ${task}`);
  const context = task === "capability.select" ? input : input.context;
  const capabilityIds = routes(context);
  const { content, index } = context.currentMessage;
  const evidence = [{ text: content, meaning: capabilityIds.join(", "), messageIndex: index }];
  if (task === "capability.select") return { mode: "selected", capabilityIds, rationale: content, evidence };
  // Gemini answered the click, repeated it as an intention, and omitted input on both attempts.
  if (context.interactionSelection) {
    const { interactionId, optionId } = context.interactionSelection;
    return {
      answerToInteraction: { interactionId, value: optionId, evidence: content, rationale: "The user selected this product." },
      intentions: [{ proposedCapability: null, objective: `Select ${content}`, resolution: "resolved", evidence,
        references: [{ target: optionId, evidence: content, expression: content }] }],
      contradictions: [],
    };
  }
  const intentions = capabilityIds.map(id => {
    const parameters = id === "commerce.search-products" ? { input: { category: "laptop", maxPriceUsd: 1500 } }
      : id === "commerce.compare-products" ? { input: { positions: [1, 2] } } : {};
    return { proposedCapability: id, objective: content, resolution: "resolved", evidence, references: [], ...parameters };
  });
  return { intentions, contradictions: [] };
}

async function json<T>(path: string, body?: unknown, status = 200): Promise<T> {
  const response = await http(origin + path, body === undefined ? {} : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const document = await response.text();
  assert.equal(response.status, status, document);
  return JSON.parse(document) as T;
}

try {
  async function session() {
    const { session } = await json<{ session: SessionRecord }>("/sessions", { domain: "commerce" }, 201);
    return `/sessions/${session.id}`;
  }
  const path = await session();
  const other = await session();
  const send = async (body: unknown, sessionPath = path) => (await json<{ result: TurnResult }>(sessionPath + "/messages", body)).result;
  const reload = async (sessionPath = path) => (await json<{ journey: JourneyView }>(sessionPath + "/journey")).journey;

  for (const [sessionPath, strategy, productId] of [[path, "decision", "lap-pro-14"], [other, "traditional", "lap-air-13"]] as const) {
    const search = await send({ turnId: "search", text: searchText, strategy: "traditional" }, sessionPath);
    assert.equal(search.checkpoint.revision, 1);
    assert(search.response.artifacts.some(item => item.kind === "product-comparison"));
    const menu = (await reload(sessionPath)).turns[0]?.result.checkpoint.interaction;
    assert(menu?.kind === "choice");
    const option = menu.options?.find(item => item.id === productId);
    assert(option && option.targetCapabilityId === "commerce.select-product");
    const clicked = { turnId: "select", text: option.label, selection: { interactionId: menu.id, optionId: option.id }, strategy };
    if (sessionPath === path) {
      assert.equal(option.label, "Nimbus Pro 14");
      const invalidChoice = await json<{ error: { code: string } }>(other + "/messages", { ...clicked, turnId: "foreign-option" }, 422);
      assert.equal(invalidChoice.error.code, "INTERACTION_SELECTION_MISMATCH");
    } else {
      const ambiguous = await json<{ error: { code: string; context: { issues: string } } }>(sessionPath + "/messages",
        { turnId: clicked.turnId, text: unspecifiedProduct, strategy }, 422);
      assert.equal(ambiguous.error.code, "MODEL_OUTPUT_INVALID");
      assert.deepEqual((JSON.parse(ambiguous.error.context.issues) as { path: unknown[] }[])[0]?.path, ["intentions", 0, "input"]);
      const afterAmbiguous = (await reload(sessionPath)).turns.at(-1)?.result.checkpoint;
      assert.equal(afterAmbiguous?.interaction?.id, menu.id);
      assert.equal(afterAmbiguous.facts.some(fact => fact.type === "commerce.selected-product"), false);
    }
    const selected = await send(clicked, sessionPath);
    assert.equal(selected.checkpoint.revision, 2);
    assert.equal(selected.checkpoint.interaction, undefined);
    const product = selected.checkpoint.facts.find(fact => fact.type === "commerce.selected-product")?.value as { id?: string } | undefined;
    assert.equal(product?.id, productId);
    assert(selected.response.message.includes(option.label));
    const click = (await reload(sessionPath)).turns.find(turn => turn.turnId === "select");
    assert(click);
    const inputTasks = click.events.filter(event => event.type === "model.completed")
      .map(event => (event.data as { task: string }).task).filter(task => task.startsWith("turn.interpret"));
    assert.deepEqual(inputTasks, ["turn.interpret"]);
    if (sessionPath === other) {
      const readTrace = async () => (await json<{ trace: { event: KernelEvent }[] }>(sessionPath + "/trace")).trace;
      const beforeReplay = await readTrace();
      const attempts = beforeReplay.map(row => row.event).filter(event => event.turnId === clicked.turnId);
      const failed = attempts.find(event => event.type === "turn.failed");
      assert(failed && failed.correlationId !== selected.traceId);
      assert.deepEqual(new Set(attempts.map(event => event.correlationId)), new Set([failed.correlationId, selected.traceId]));
      const committed = attempts.filter(event => event.correlationId === selected.traceId);
      assert(committed.some(event => event.type === "turn.completed"));
      assert.deepEqual(click.events.map(event => event.id).sort(), committed.map(event => event.id).sort());
      const replay = await send(clicked, sessionPath);
      assert.deepEqual(replay, { ...selected, replayed: true });
      assert.deepEqual(await readTrace(), beforeReplay);
    }
  }

  const { attachment } = await json<{ attachment: MediaAttachment }>(path + "/attachments", { name: "pixel.png", mimeType: "image/png", data: png }, 201);
  assert.deepEqual(Buffer.from(await (await http(origin + attachment.url)).arrayBuffer()), Buffer.from(png, "base64"));
  const image = { text: question, attachmentIds: [attachment.id], strategy: "traditional" };
  assert.equal((await http(origin + other + "/attachments/" + attachment.id)).status, 404);
  const alien = await json<{ error: { code: string } }>(other + "/messages", image, 404);
  assert.equal(alien.error.code, "ATTACHMENT_NOT_FOUND");
  const inspected = await send({ ...image, turnId: "image" });
  assert.equal(inspected.response.message, caption);
  assert.deepEqual(seenImages, [`data:image/png;base64,${png}`]);

  const journey = await reload();
  assert.deepEqual(journey.turns.map(turn => [turn.turnId, turn.strategy, turn.result.checkpoint.revision]),
    [["search", "traditional", 1], ["select", "decision", 2], ["image", "traditional", 3]]);
  assert.deepEqual(journey.turns.map(turn => turn.events.filter(event => event.type === "model.completed")
    .map(event => event.data as { task: string; model: string }).filter(call => call.task === "capability.select").map(call => call.model)),
    [[chatModel], [decisionModel], [chatModel]]);
  const last = journey.turns.at(-1);
  assert.deepEqual(last?.attachments, [attachment]);
  assert.deepEqual(last.result.response.artifacts.find(item => item.kind === "image-gallery")?.data, { images: [attachment], description: caption });
  const { trace } = await json<{ trace: { event: KernelEvent }[] }>(path + "/trace");
  assert(trace.some(({ event }) => event.type === "turn.completed"));
  assert(!JSON.stringify({ journey, trace }).includes(png));
  process.stdout.write("Passed: product clicks with omitted input in both routing modes, retry and replay traces, PNG vision payload, gallery reload and session isolation.\n");
} finally {
  globalThis.fetch = http;
  await new Promise<void>(resolve => server.close(() => { resolve(); }));
  await runtime.close();
}
