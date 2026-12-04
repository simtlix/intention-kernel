import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type { E2EScenario, TurnExpectation } from "./scenarios.js";

export interface TurnReport {
  readonly message: string;
  readonly turnId: string;
  readonly response: unknown;
  readonly expected: TurnExpectation;
  readonly observed: unknown;
  readonly assertions: readonly Readonly<{ name: string; passed: boolean; details: string }>[];
  readonly passed: boolean;
  readonly durationMs: number;
}

export interface ScenarioReport {
  readonly scenario: E2EScenario;
  readonly sessionId?: string;
  readonly turns: readonly TurnReport[];
  readonly passed: boolean;
  readonly error?: string;
}

export interface SuiteReport {
  readonly startedAt: string;
  readonly completedAt?: string;
  readonly model: string;
  readonly scenarios: readonly ScenarioReport[];
  readonly passed: boolean;
}

export async function persistReport(directory: string, report: SuiteReport): Promise<void> {
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, "report.json"), JSON.stringify(report, null, 2), "utf8");
  await writeFile(path.join(directory, "report.html"), renderHtml(report), "utf8");
}

function renderHtml(report: SuiteReport): string {
  const scenarios = report.scenarios.map((item) => `<section class="scenario ${item.passed ? "pass" : "fail"}">
    <h2>${escapeHtml(item.scenario.id)} — ${item.passed ? "PASS" : "FAIL"}</h2>
    <p>${escapeHtml(item.scenario.purpose)}</p>
    ${item.error === undefined ? "" : `<pre>${escapeHtml(item.error)}</pre>`}
    ${item.turns.map((turn, index) => `<article class="turn ${turn.passed ? "pass" : "fail"}">
      <h3>Turn ${String(index + 1)} — ${turn.passed ? "PASS" : "FAIL"}</h3>
      <h4>Message</h4><pre>${escapeHtml(turn.message)}</pre>
      <h4>Response</h4><pre>${escapeHtml(JSON.stringify(turn.response, null, 2))}</pre>
      <h4>Assertions</h4><pre>${escapeHtml(JSON.stringify(turn.assertions, null, 2))}</pre>
      <h4>Observed data and trace</h4><pre>${escapeHtml(JSON.stringify(turn.observed, null, 2))}</pre>
    </article>`).join("\n")}
  </section>`).join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Intention Kernel E2E</title><style>
  :root{font-family:Inter,system-ui,sans-serif;color:#18202b;background:#eef2f7}body{margin:0;padding:32px;max-width:1400px;margin:auto}header,.scenario,.turn{background:white;border:1px solid #dfe5ec;border-radius:14px;padding:20px;margin-bottom:18px}.pass{border-left:5px solid #16834d}.fail{border-left:5px solid #c93636}h1,h2,h3{margin-top:0}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f6f8fb;padding:14px;border-radius:9px;font-size:13px}article{margin-top:16px}small{color:#617083}</style></head><body>
  <header><h1>Intention Kernel — real Gemini E2E</h1><p>Status: <strong>${report.passed ? "PASS" : "FAIL"}</strong> · Model: ${escapeHtml(report.model)} · Started: ${escapeHtml(report.startedAt)} · Completed: ${escapeHtml(report.completedAt ?? "running")}</p></header>
  ${scenarios}</body></html>`;
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
