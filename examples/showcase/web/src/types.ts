export type Domain = "commerce" | "travel" | "support";
export type SelectionStrategy = "traditional" | "decision";

export interface Attachment {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly url: string;
}

export interface ChoiceSelection {
  readonly interactionId: string;
  readonly optionId: string;
}

export interface Interaction {
  readonly id: string;
  readonly kind: string;
  readonly goal: string;
  readonly options?: readonly Readonly<{ id: string; label: string }>[];
}

export interface ComposerInput {
  readonly text: string;
  readonly files: readonly File[];
  readonly selection?: ChoiceSelection;
}

export interface KernelEvent {
  readonly id: string;
  readonly type: string;
  readonly version: number;
  readonly occurredAt: string;
  readonly threadId: string;
  readonly turnId: string;
  readonly stepId?: string;
  readonly sequence: number;
  readonly correlationId: string;
  readonly causationId?: string;
  readonly category: "trace" | "audit" | "integration";
  readonly data: unknown;
}

export interface FactRecord {
  readonly type: string;
  readonly version: number;
  readonly value: unknown;
  readonly evidenceIds: readonly string[];
  readonly dependsOn: readonly Readonly<{ type: string; version: number }>[];
  readonly evidence: readonly EvidenceRecord[];
  readonly producedBy: Readonly<{
    capabilityId: string;
    capabilityVersion: number;
    turnId: string;
    stepId: string;
  }>;
}

export interface EvidenceRecord {
  readonly id: string;
  readonly source: "user" | "fact" | "capability" | "external";
  readonly content: string;
  readonly data?: unknown;
}

export interface ConversationMessage {
  readonly role: "user" | "assistant";
  readonly content: string;
  readonly at: string;
}

export interface TurnResponse {
  readonly status: "completed" | "failed";
  readonly grounded: boolean;
  readonly source: "model" | "canonical" | "technical_fallback";
  readonly message: string;
  readonly claims: readonly Readonly<{ text: string; evidenceIds: readonly string[] }>[];
  readonly interaction?: Interaction;
  readonly artifacts: readonly Readonly<{ id: string; kind: string; data: unknown }>[];
  readonly traceId?: string;
}

export interface TurnResult {
  readonly response: TurnResponse;
  readonly checkpoint: Readonly<{
    schemaVersion: 1;
    revision: number;
    agentFingerprint: string;
    messages: readonly ConversationMessage[];
    facts: readonly FactRecord[];
    agenda: readonly unknown[];
    interaction?: Interaction;
    effects: readonly unknown[];
  }>;
  readonly threadId: string;
  readonly turnId: string;
  readonly traceId: string;
  readonly replayed: boolean;
}

export interface JourneyTurn {
  readonly strategy: SelectionStrategy;
  readonly attachments?: readonly Attachment[];
  readonly turnId: string;
  readonly committedAt: string;
  readonly message: string;
  readonly result: TurnResult;
  readonly events: readonly KernelEvent[];
}

export interface CapabilityManifest {
  readonly id: string;
  readonly version: number;
  readonly description: string;
  readonly effect: "none" | "read" | "write";
  readonly confirmation: "none" | "required" | "capability";
  readonly requires: readonly Readonly<{ type: string; version: number; description: string }>[];
  readonly provides: readonly Readonly<{ type: string; version: number }>[];
  readonly invalidates: readonly Readonly<{ type: string; version: number }>[];
  readonly integration: Readonly<{ port: string | null; adapter: string }>;
  readonly guidance: Readonly<{ whenToUse: readonly string[]; whenNotToUse: readonly string[]; examples: readonly string[] }> | null;
}

export interface Journey {
  readonly session: Readonly<{ id: string; domain: Domain; threadId: string }>;
  readonly agent: Readonly<{
    id: string;
    version: number;
    identity: string;
    capabilities: readonly CapabilityManifest[];
  }>;
  readonly runtime: Readonly<{
    model: string;
    modelAdapter: string;
    durabilityAdapter: string;
    eventAdapter: string;
    domainPort: string;
  }>;
  readonly turns: readonly JourneyTurn[];
}

export interface TraceRecord {
  readonly turnId: string;
  readonly sequence: number;
  readonly event: KernelEvent;
  readonly occurredAt: string;
}

export interface LiveTurn {
  readonly strategy: SelectionStrategy;
  readonly turnId: string;
  readonly message: string;
  readonly events: readonly KernelEvent[];
  readonly startedAt: number;
  readonly failed?: boolean;
}
