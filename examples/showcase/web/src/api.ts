import type { Attachment, ChoiceSelection, Domain, Journey, SelectionStrategy, TraceRecord, TurnResult } from "./types";

async function request<T>(input: RequestInfo | URL, init?: RequestInit): Promise<T> {
  const response = await fetch(input, init);
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const code = readErrorCode(payload);
    throw new Error(code ?? `HTTP_${String(response.status)}`);
  }
  return payload as T;
}

export async function checkHealth(): Promise<void> {
  await request<{ status: string }>("/health");
}

export async function createSession(domain: Domain): Promise<Journey["session"]> {
  const payload = await request<{ session: Journey["session"] }>("/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ domain }),
  });
  return payload.session;
}

export async function uploadAttachment(sessionId: string, file: File): Promise<Attachment> {
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => { reject(new Error(`Could not read ${file.name}.`)); };
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== "string" || !result.includes(",")) {
        reject(new Error(`Could not read ${file.name}.`));
        return;
      }
      resolve(result.slice(result.indexOf(",") + 1));
    };
    reader.readAsDataURL(file);
  });
  const payload = await request<{ attachment: Attachment }>(`/sessions/${encodeURIComponent(sessionId)}/attachments`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: file.name, mimeType: file.type, data }),
  });
  return payload.attachment;
}

export async function sendMessage(sessionId: string, message: {
  turnId: string; text: string; strategy: SelectionStrategy; attachmentIds?: readonly string[]; selection?: ChoiceSelection;
}): Promise<TurnResult> {
  const payload = await request<{ result: TurnResult }>(`/sessions/${encodeURIComponent(sessionId)}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(message),
  });
  return payload.result;
}

export async function getJourney(sessionId: string): Promise<Journey> {
  const payload = await request<{ journey: Journey }>(`/sessions/${encodeURIComponent(sessionId)}/journey`);
  return payload.journey;
}

export async function getTrace(sessionId: string): Promise<readonly TraceRecord[]> {
  const payload = await request<{ trace: readonly TraceRecord[] }>(`/sessions/${encodeURIComponent(sessionId)}/trace`);
  return payload.trace;
}

function readErrorCode(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  const error: unknown = (value as Record<string, unknown>)["error"];
  if (typeof error !== "object" || error === null) return null;
  const code: unknown = (error as Record<string, unknown>)["code"];
  return typeof code === "string" ? code : null;
}
