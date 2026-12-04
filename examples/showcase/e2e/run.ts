import { createServer } from "node:http";
import path from "node:path";
import { randomUUID } from "node:crypto";

import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createShowcaseRuntime, type Domain } from "../src/runtime.js";
import { persistReport, type ScenarioReport, type SuiteReport, type TurnReport } from "./report.js";
import { scenarios, type E2EScenario, type TurnExpectation } from "./scenarios.js";

const config = loadConfig();
const selectedId = argument("scenario");
const selected = selectedId === undefined ? scenarios : scenarios.filter((scenario) => scenario.id === selectedId);
if (selected.length === 0) throw new Error(`UNKNOWN_SCENARIO:${selectedId ?? ""}`);
const outputDirectory = path.resolve(argument("output") ?? path.join(".e2e-runs", new Date().toISOString().replaceAll(":", "-")));
const runtime = await createShowcaseRuntime(config);
const server = createServer(createApp(runtime));
await new Promise<void>((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});
const address = server.address();
if (address === null || typeof address === "string") throw new Error("E2E_SERVER_ADDRESS_UNAVAILABLE");
const baseUrl = `http://127.0.0.1:${String(address.port)}`;
let suite: SuiteReport = { startedAt: new Date().toISOString(), model: config.geminiModel, scenarios: [], passed: false };

try {
  for (const scenario of selected) {
    const report = await runScenario(baseUrl, scenario);
    suite = { ...suite, scenarios: [...suite.scenarios, report], passed: false };
    await persistReport(outputDirectory, suite);
  }
  suite = { ...suite, completedAt: new Date().toISOString(), passed: suite.scenarios.every((scenario) => scenario.passed) };
  await persistReport(outputDirectory, suite);
  process.stdout.write(JSON.stringify({
    status: suite.passed ? "passed" : "failed",
    scenarios: suite.scenarios.map((scenario) => ({ id: scenario.scenario.id, passed: scenario.passed, turns: scenario.turns.length })),
    reportDirectory: outputDirectory,
  }, null, 2) + "\n");
  if (!suite.passed) process.exitCode = 1;
} finally {
  await new Promise<void>((resolve, reject) => server.close((error) => {
    if (error === undefined) resolve();
    else reject(error);
  }));
  await runtime.close();
}

async function runScenario(baseUrl: string, scenario: E2EScenario): Promise<ScenarioReport> {
  const turns: TurnReport[] = [];
  try {
    const created = await jsonRequest(`${baseUrl}/sessions`, { method: "POST", body: { domain: scenario.domain } });
    const sessionId = readString(created, ["session", "id"]);
    let priorTurnId: string | undefined;
    for (const turn of scenario.turns) {
      const currentTurnId = turn.reusePreviousTurnId === true && priorTurnId !== undefined ? priorTurnId : randomUUID();
      const writeCountBefore = await countWrites(scenario.domain);
      const started = performance.now();
      const body = await jsonRequest(`${baseUrl}/sessions/${sessionId}/messages`, { method: "POST", body: { text: turn.message, turnId: currentTurnId } });
      const durationMs = Math.round(performance.now() - started);
      const writeCountAfter = await countWrites(scenario.domain);
      const traceBody = await jsonRequest(`${baseUrl}/sessions/${sessionId}/trace`, { method: "GET" });
      const trace = readArray(traceBody, ["trace"]).filter((entry) => readOptionalString(entry, ["turnId"]) === currentTurnId);
      const result = readObject(body, ["result"]);
      const assertions = evaluate(turn.expect, result, trace, writeCountAfter - writeCountBefore, turn.reusePreviousTurnId === true);
      turns.push({
        message: turn.message,
        turnId: currentTurnId,
        response: readUnknown(result, ["response"]),
        expected: turn.expect,
        observed: {
          replayed: readUnknown(result, ["replayed"]),
          checkpoint: readUnknown(result, ["checkpoint"]),
          writeCountBefore,
          writeCountAfter,
          trace,
        },
        assertions,
        passed: assertions.every((assertion) => assertion.passed),
        durationMs,
      });
      await persistReport(outputDirectory, { ...suite, scenarios: [...suite.scenarios, { scenario, sessionId, turns, passed: turns.every((item) => item.passed) }], passed: false });
      priorTurnId = currentTurnId;
      if (!turns.at(-1)?.passed) break;
    }
    return { scenario, sessionId, turns, passed: turns.length === scenario.turns.length && turns.every((turn) => turn.passed) };
  } catch (error) {
    return { scenario, turns, passed: false, error: publicError(error) };
  }
}

function evaluate(expectation: TurnExpectation, result: Record<string, unknown>, trace: readonly unknown[], writeDelta: number, replayRequest: boolean) {
  const response = readObject(result, ["response"]);
  const checkpoint = readObject(result, ["checkpoint"]);
  const facts = readArray(checkpoint, ["facts"]);
  const factTypes = facts.flatMap((fact) => {
    const type = readOptionalString(fact, ["type"]);
    return type === undefined ? [] : [type];
  });
  const invoked = trace.flatMap((entry) => {
    const event = readUnknown(entry, ["event"]);
    if (readOptionalString(event, ["type"]) !== "capability.invoked") return [];
    const id = readOptionalString(event, ["data", "capabilityId"]);
    return id === undefined ? [] : [id];
  });
  const eventTypes = trace.flatMap((entry) => {
    const type = readOptionalString(entry, ["event", "type"]);
    return type === undefined ? [] : [type];
  });
  const interaction = readUnknown(response, ["interaction"]);
  const interactionKind = readOptionalString(interaction, ["kind"]);
  const planInputs = extractPlanInputs(trace);
  const knownEvidence = new Set(facts.flatMap((fact) => readArrayOrEmpty(fact, ["evidence"]).flatMap((evidence) => {
    const id = readOptionalString(evidence, ["id"]);
    return id === undefined ? [] : [id];
  })));
  const responseMessage = readOptionalString(response, ["message"]) ?? "";
  const responseClaims = readArrayOrEmpty(response, ["claims"]);
  const expectedCapabilities = expectation.capabilities;
  const expectedFacts = expectation.facts ?? [];
  const expectedReplayed = expectation.replayed ?? false;
  const assertions = [
    assertion("response completed", readOptionalString(response, ["status"]) === "completed", JSON.stringify(readUnknown(response, ["status"]))),
    assertion("response grounded", readUnknown(response, ["grounded"]) === true, JSON.stringify(readUnknown(response, ["grounded"]))),
    assertion("response composed by model", readOptionalString(response, ["source"]) === "model", JSON.stringify(readUnknown(response, ["source"]))),
    assertion("response message is non-empty", (readOptionalString(response, ["message"])?.trim().length ?? 0) > 0, readOptionalString(response, ["message"]) ?? "missing"),
    assertion("claim spans and evidence are independently valid", responseClaims.every((claim) => {
      const text = readOptionalString(claim, ["text"]);
      const ids = readArrayOrEmpty(claim, ["evidenceIds"]);
      return text !== undefined && responseMessage.includes(text) && ids.length > 0 && ids.every((id) => typeof id === "string" && knownEvidence.has(id));
    }), `${String(responseClaims.length)} claims inspected`),
    assertion("replay status", readUnknown(result, ["replayed"]) === expectedReplayed, `expected ${String(expectedReplayed)}, observed ${String(readUnknown(result, ["replayed"]))}`),
    assertion("expected facts are durable", expectedFacts.every((type) => factTypes.includes(type)), `expected ${expectedFacts.join(", ")}; observed ${factTypes.join(", ")}`),
    assertion("write delta", writeDelta === (expectation.writeDelta ?? 0), `expected ${String(expectation.writeDelta ?? 0)}, observed ${String(writeDelta)}`),
    assertion("no private reasoning leaked", !containsPrivateReasoning(trace), "trace inspected recursively"),
  ];
  if (expectedCapabilities !== undefined && !replayRequest) {
    assertions.push(assertion("capabilities invoked", sameMembers(invoked, expectedCapabilities), `expected ${expectedCapabilities.join(", ")}; observed ${invoked.join(", ")}`));
  }
  for (const [type, expected] of Object.entries(expectation.factValues ?? {})) {
    const fact = facts.find(candidate => readOptionalString(candidate, ["type"]) === type);
    const value = readUnknown(fact, ["value"]);
    assertions.push(assertion(`durable value of ${type}`, partialMatch(value, expected),
      `expected ${JSON.stringify(expected)}; observed ${JSON.stringify(value)}`));
  }
  if (expectation.planInputs !== undefined && !replayRequest) {
    assertions.push(assertion("normalized plan inputs", Object.entries(expectation.planInputs).every(([capability, expected]) =>
      partialMatch(planInputs[capability], expected),
    ), `expected ${JSON.stringify(expectation.planInputs)}; observed ${JSON.stringify(planInputs)}`));
  }
  if (!replayRequest) {
    assertions.push(assertion("causal turn trace persisted", eventTypes.includes("turn.started") && eventTypes.includes("turn.completed"), eventTypes.join(" -> ")));
    assertions.push(assertion("model interpretation traced", eventTypes.includes("intention.interpreted") && eventTypes.includes("plan.created"), eventTypes.join(", ")));
  }
  if (expectation.interaction !== undefined) {
    const passed = expectation.interaction === "none"
      ? interaction === undefined
      : expectation.interaction === "present"
        ? interaction !== undefined
        : interactionKind === expectation.interaction;
    assertions.push(assertion("interaction contract", passed, `expected ${expectation.interaction}; observed ${interactionKind ?? "none"}`));
  }
  return assertions;
}

function extractPlanInputs(trace: readonly unknown[]): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const entry of trace) {
    if (readOptionalString(entry, ["event", "type"]) !== "plan.created") continue;
    for (const step of readArrayOrEmpty(entry, ["event", "data", "steps"])) {
      const capability = readOptionalString(step, ["capabilityId"]);
      if (capability !== undefined) output[capability] = readUnknown(step, ["input"]);
    }
  }
  return output;
}

function partialMatch(actual: unknown, expected: unknown): boolean {
  if (Array.isArray(expected)) return Array.isArray(actual) && expected.length === actual.length && expected.every((value) => actual.some((candidate) => partialMatch(candidate, value)));
  if (typeof expected === "object" && expected !== null) {
    if (typeof actual !== "object" || actual === null || Array.isArray(actual)) return false;
    return Object.entries(expected).every(([key, value]) => partialMatch((actual as Record<string, unknown>)[key], value));
  }
  return Object.is(actual, expected);
}

async function countWrites(domain: Domain): Promise<number> {
  const table = domain === "commerce" ? "commerce_quotes" : domain === "travel" ? "travel_itineraries" : "support_tickets";
  const result = await runtime.pool.query(`SELECT count(*)::int AS count FROM ${table}`);
  const row = result.rows[0] as { readonly count?: unknown } | undefined;
  if (typeof row?.count !== "number") throw new Error("INVALID_WRITE_COUNT");
  return row.count;
}

async function jsonRequest(url: string, options: { readonly method: "GET" | "POST"; readonly body?: unknown }): Promise<unknown> {
  const response = await fetch(url, {
    method: options.method,
    ...(options.body === undefined ? {} : {
      headers: { "content-type": "application/json" },
      body: JSON.stringify(options.body),
    }),
    signal: AbortSignal.timeout(210_000),
  });
  const body: unknown = await response.json();
  if (!response.ok) throw new Error(`HTTP_${String(response.status)}:${JSON.stringify(body)}`);
  return body;
}

function assertion(name: string, passed: boolean, details: string) {
  return { name, passed, details };
}

function sameMembers(actual: readonly string[], expected: readonly string[]): boolean {
  const left = [...new Set(actual)].sort();
  const right = [...new Set(expected)].sort();
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function containsPrivateReasoning(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsPrivateReasoning);
  if (typeof value !== "object" || value === null) return false;
  return Object.entries(value).some(([key, child]) =>
    ["chainOfThought", "privateReasoning", "rawReasoning"].includes(key) || containsPrivateReasoning(child),
  );
}

function readObject(value: unknown, path: readonly string[]): Record<string, unknown> {
  const found = readUnknown(value, path);
  if (typeof found !== "object" || found === null || Array.isArray(found)) throw new Error(`EXPECTED_OBJECT:${path.join(".")}`);
  return found as Record<string, unknown>;
}

function readArray(value: unknown, path: readonly string[]): readonly unknown[] {
  const found = readUnknown(value, path);
  if (!Array.isArray(found)) throw new Error(`EXPECTED_ARRAY:${path.join(".")}`);
  return found;
}

function readArrayOrEmpty(value: unknown, path: readonly string[]): readonly unknown[] {
  const found = readUnknown(value, path);
  return Array.isArray(found) ? found : [];
}

function readString(value: unknown, path: readonly string[]): string {
  const found = readUnknown(value, path);
  if (typeof found !== "string") throw new Error(`EXPECTED_STRING:${path.join(".")}`);
  return found;
}

function readOptionalString(value: unknown, path: readonly string[]): string | undefined {
  const found = readUnknown(value, path);
  return typeof found === "string" ? found : undefined;
}

function readUnknown(value: unknown, path: readonly string[]): unknown {
  let current = value;
  for (const part of path) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length);
}

function publicError(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return "Unknown E2E failure";
}
