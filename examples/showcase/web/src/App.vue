<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Activity, Bot, ChevronLeft, ChevronRight, CircleStop, Gauge, Layers3, Pause, Play, RotateCcw, Sparkles } from "@lucide/vue";

import { checkHealth, createSession, getJourney, getTrace, sendMessage, uploadAttachment } from "./api";
import ConversationPane from "./components/ConversationPane.vue";
import EventInspector from "./components/EventInspector.vue";
import KernelHero from "./components/KernelHero.vue";
import TimelinePane from "./components/TimelinePane.vue";
import { factsVisibleAt, objectiveFor, presentation, progressAt, stageMeta, type TraceStage } from "./trace";
import type { Attachment, ComposerInput, Domain, Journey, JourneyTurn, KernelEvent, LiveTurn, SelectionStrategy } from "./types";

const domains: readonly Readonly<{ id: Domain; label: string; subtitle: string }>[] = [
  { id: "commerce", label: "Commerce", subtitle: "Discover, compare, select and quote" },
  { id: "travel", label: "Travel", subtitle: "Explore, compare and build itineraries" },
  { id: "support", label: "Support", subtitle: "Answer, prepare and submit requests" },
];

const health = ref<"connecting" | "ready" | "error">("connecting");
const domain = ref<Domain>("commerce");
const strategyPreference = "intention-observatory.selection-strategy";
const strategy = ref<SelectionStrategy>("traditional");
const journey = ref<Journey | null>(null);
const sessionId = ref<string | null>(null);
const selectedTurnId = ref<string | null>(null);
const activeSequence = ref(0);
const liveTurn = ref<LiveTurn | null>(null);
const busy = ref(false);
const error = ref<string | null>(null);
const isPlaying = ref(false);
let replayTimer: number | null = null;
let tracePoller: number | null = null;
let uploaded = new WeakMap<File, Attachment>();
interface MessageAttempt {
  input: ComposerInput;
  strategy: SelectionStrategy;
  turnId: string;
  previousTraceId: string | undefined;
}
let lastAttempt: MessageAttempt | undefined;
let pendingHistoryNavigation = false;

const turns = computed(() => journey.value?.turns ?? []);
const selectedTurn = computed<JourneyTurn | null>(() => turns.value.find((turn) => turn.turnId === selectedTurnId.value) ?? null);
const viewingLiveTurn = computed(() => liveTurn.value !== null && selectedTurnId.value === liveTurn.value.turnId);
const events = computed<readonly KernelEvent[]>(() => viewingLiveTurn.value ? liveTurn.value?.events ?? [] : selectedTurn.value?.events ?? []);
const activeEvent = computed(() => events.value.find((event) => event.sequence === activeSequence.value) ?? events.value.at(-1) ?? null);
const activeStage = computed<TraceStage>(() => activeEvent.value === null ? "entry" : presentation(activeEvent.value).stage);
const visibleFacts = computed(() => factsVisibleAt(selectedTurn.value, events.value, activeSequence.value));
const objective = computed(() => {
  const resolved = objectiveFor(selectedTurn.value, events.value);
  return resolved === "Waiting for a message" && liveTurn.value !== null ? liveTurn.value.message : resolved;
});
const progress = computed(() => viewingLiveTurn.value
  ? ({ entry: 8, context: 18, interpret: 34, plan: 50, execute: 68, learn: 82, respond: 94, commit: 100 } satisfies Record<TraceStage, number>)[activeStage.value]
  : progressAt(events.value, activeSequence.value));
const uniqueCapabilities = computed(() => new Set(events.value.filter((event) => event.type === "capability.invoked").map((event) => {
  const data = typeof event.data === "object" && event.data !== null ? event.data as Record<string, unknown> : {};
  return typeof data["capabilityId"] === "string" ? data["capabilityId"] : "unknown";
})).size);
const modelCalls = computed(() => events.value.filter((event) => event.type === "model.completed").length);
const turnDuration = computed(() => {
  const first = events.value[0];
  const last = events.value.at(-1);
  if (first === undefined || last === undefined) return "—";
  const duration = new Date(last.occurredAt).getTime() - new Date(first.occurredAt).getTime();
  return duration < 1_000 ? `${String(Math.max(duration, 0))} ms` : `${(Math.max(duration, 0) / 1_000).toFixed(1)} s`;
});
const objectiveState = computed(() => busy.value && viewingLiveTurn.value
  ? "working"
  : liveTurn.value?.failed === true && viewingLiveTurn.value
    ? "failed"
  : selectedTurn.value?.result.response.status === "failed"
    ? "failed"
    : selectedTurn.value?.result.response.interaction === undefined
      ? "satisfied"
      : "waiting for input");

onMounted(async () => {
  window.addEventListener("popstate", navigateHistory);
  try {
    if (localStorage.getItem(strategyPreference) === "decision") strategy.value = "decision";
  } catch { /* Storage may be unavailable in a private browsing context. */ }
  await boot(domain.value);
});

function setStrategy(value: SelectionStrategy) {
  strategy.value = value;
  try { localStorage.setItem(strategyPreference, value); } catch { /* The current session keeps its preference. */ }
}

onBeforeUnmount(() => {
  window.removeEventListener("popstate", navigateHistory);
  stopReplay();
  stopTracePolling();
});

watch(events, (current) => {
  if (viewingLiveTurn.value && current.length > 0 && !isPlaying.value) activeSequence.value = current.at(-1)?.sequence ?? 0;
});

function navigateHistory() {
  if (busy.value) { pendingHistoryNavigation = true; return; }
  pendingHistoryNavigation = false;
  void boot(domain.value);
}

watch(busy, (isBusy) => {
  if (!isBusy && pendingHistoryNavigation) navigateHistory();
});

function showConversation(next: Journey) {
  stopReplay();
  stopTracePolling();
  domain.value = next.session.domain;
  sessionId.value = next.session.id;
  journey.value = next;
  const latest = next.turns.at(-1);
  selectedTurnId.value = latest?.turnId ?? null;
  activeSequence.value = latest?.events.at(-1)?.sequence ?? 0;
  liveTurn.value = null;
  uploaded = new WeakMap();
  lastAttempt = undefined;
}

async function boot(nextDomain: Domain) {
  error.value = null;
  health.value = "connecting";
  try {
    await checkHealth();
    health.value = "ready";
    const target = new URL(window.location.href).searchParams.get("session");
    if (!target) await newConversation(nextDomain);
    else {
      busy.value = true;
      const latest = await getJourney(target);
      if (target === sessionId.value) journey.value = latest;
      else showConversation(latest);
    }
  } catch (cause) {
    health.value = "error";
    error.value = publicError(cause);
  } finally {
    busy.value = false;
  }
}

async function newConversation(nextDomain = domain.value) {
  if (busy.value) return;
  stopReplay();
  error.value = null;
  busy.value = true;
  try {
    const session = await createSession(nextDomain);
    const next = await getJourney(session.id);
    const url = new URL(window.location.href);
    const hasPrevious = url.searchParams.has("session");
    url.searchParams.set("session", session.id);
    if (hasPrevious) window.history.pushState(null, "", url);
    else window.history.replaceState(null, "", url);
    showConversation(next);
    health.value = "ready";
  } catch (cause) {
    error.value = publicError(cause);
  } finally {
    busy.value = false;
  }
}

async function changeDomain(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  if (value !== "commerce" && value !== "travel" && value !== "support") return;
  await newConversation(value);
}

async function runMessage(input: ComposerInput): Promise<boolean> {
  const id = sessionId.value;
  const current = journey.value;
  if (busy.value || id === null || current === null) return false;
  const { text: message, selection, files } = input;
  if (selection) {
    const active = current.turns.at(-1)?.result.checkpoint.interaction;
    if (active?.kind !== "choice" || active.id !== selection.interactionId || !active.options?.some(option => option.id === selection.optionId)) return false;
  }
  stopReplay();
  const mode = strategy.value;
  const previous = lastAttempt;
  const same = previous?.strategy === mode && previous.input.text === message &&
    previous.input.selection?.interactionId === selection?.interactionId && previous.input.selection?.optionId === selection?.optionId &&
    previous.input.files.length === files.length && previous.input.files.every((file, i) => file === files[i]);
  const turnId = same && previous ? previous.turnId : crypto.randomUUID();
  const previousTraceId = same ? liveTurn.value?.events.at(-1)?.correlationId ?? previous?.previousTraceId : undefined;
  const attempt = { turnId, input, strategy: mode, previousTraceId };
  lastAttempt = attempt;
  busy.value = true;
  error.value = null;
  liveTurn.value = { turnId, message, strategy: mode, events: [], startedAt: performance.now() };
  selectedTurnId.value = turnId;
  activeSequence.value = 0;
  try {
    const attachments: Attachment[] = [];
    for (const file of files) {
      const attached = uploaded.get(file) ?? await uploadAttachment(id, file);
      uploaded.set(file, attached);
      attachments.push(attached);
    }
    startTracePolling(id, attempt);
    const result = await sendMessage(id, {
      text: message, turnId, strategy: mode, ...(selection ? { selection } : {}),
      ...(attachments.length ? { attachmentIds: attachments.map(attachment => attachment.id) } : {}),
    });
    stopTracePolling();
    lastAttempt = undefined;
    try {
      journey.value = await getJourney(id);
    } catch (cause) {
      const turn: JourneyTurn = { turnId, message, strategy: mode, attachments, result, events: liveTurn.value?.events ?? [], committedAt: new Date().toISOString() };
      journey.value = { ...current, turns: [...current.turns.filter(item => item.turnId !== turnId), turn] };
      error.value = `Turn saved. Could not refresh the journey: ${publicError(cause)}`;
    }
    selectedTurnId.value = turnId;
    liveTurn.value = null;
    activeSequence.value = selectedTurn.value?.events.at(-1)?.sequence ?? 0;
    if (result.response.status === "failed") error.value = result.response.message;
    return result.response.status !== "failed";
  } catch (cause) {
    stopTracePolling();
    try { await refreshLiveTrace(id, attempt); } catch { /* Preserve the send error even if trace refresh also fails. */ }
    if (liveTurn.value?.turnId === turnId) liveTurn.value = { ...liveTurn.value, failed: true };
    error.value = publicError(cause);
    return false;
  } finally {
    busy.value = false;
  }
}

function startTracePolling(id: string, attempt: MessageAttempt) {
  stopTracePolling();
  const poll = async () => {
    try {
      await refreshLiveTrace(id, attempt);
    } catch {
      // The message request remains authoritative; a transient polling failure is non-fatal.
    }
  };
  void poll();
  tracePoller = window.setInterval(() => void poll(), 420);
}

async function refreshLiveTrace(id: string, attempt: MessageAttempt) {
  const trace = await getTrace(id);
  if (lastAttempt !== attempt || liveTurn.value?.turnId !== attempt.turnId) return;
  const turnEvents = trace.filter(record => record.turnId === attempt.turnId).map(record => record.event);
  const latest = turnEvents.at(-1);
  if (!latest || (attempt.previousTraceId !== undefined && latest.correlationId === attempt.previousTraceId)) return;
  const currentEvents = turnEvents.filter(event => event.correlationId === latest.correlationId)
    .sort((left, right) => left.sequence - right.sequence);
  if (liveTurn.value.events.at(-1)?.correlationId === latest.correlationId && currentEvents.length < liveTurn.value.events.length) return;
  liveTurn.value = { ...liveTurn.value, events: currentEvents };
}

function stopTracePolling() {
  if (tracePoller !== null) window.clearInterval(tracePoller);
  tracePoller = null;
}

function selectTurn(turnId: string) {
  stopReplay();
  selectedTurnId.value = turnId;
  const targetEvents = liveTurn.value?.turnId === turnId ? liveTurn.value.events : turns.value.find((turn) => turn.turnId === turnId)?.events ?? [];
  activeSequence.value = targetEvents.at(-1)?.sequence ?? 0;
}

function selectEvent(sequence: number) {
  stopReplay();
  activeSequence.value = sequence;
}

function step(delta: number) {
  stopReplay();
  if (events.value.length === 0) return;
  const currentIndex = Math.max(0, events.value.findIndex((event) => event.sequence === activeSequence.value));
  const nextIndex = Math.min(events.value.length - 1, Math.max(0, currentIndex + delta));
  activeSequence.value = events.value[nextIndex]?.sequence ?? activeSequence.value;
}

function toggleReplay() {
  if (isPlaying.value) {
    stopReplay();
    return;
  }
  if (events.value.length === 0) return;
  const currentIndex = events.value.findIndex((event) => event.sequence === activeSequence.value);
  if (currentIndex >= events.value.length - 1 || currentIndex < 0) activeSequence.value = events.value[0]?.sequence ?? 0;
  isPlaying.value = true;
  replayTimer = window.setInterval(() => {
    const index = events.value.findIndex((event) => event.sequence === activeSequence.value);
    const next = events.value[index + 1];
    if (next === undefined) {
      stopReplay();
      return;
    }
    activeSequence.value = next.sequence;
  }, 760);
}

function stopReplay() {
  if (replayTimer !== null) window.clearInterval(replayTimer);
  replayTimer = null;
  isPlaying.value = false;
}

function restartReplay() {
  stopReplay();
  activeSequence.value = events.value[0]?.sequence ?? 0;
}

function publicError(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : "UNEXPECTED_ERROR";
  return message === "SESSION_MANIFEST_CHANGED"
    ? "This conversation uses an earlier agent version. Start a new conversation with + to continue. Use the browser Back button to return to this history."
    : message;
}
</script>

<template>
  <div class="observatory-shell">
    <header class="app-header">
      <div class="brand-lockup">
        <a href="https://simtlix.github.io/intention-kernel/" target="_blank" rel="noopener noreferrer" aria-label="Intention Kernel website">
          <img src="/brand/intention-kernel-lockup-dark.svg" alt="Intention Kernel" width="136" height="42" />
        </a>
        <span>Live Observatory</span>
      </div>

      <div class="agent-switcher">
        <Bot :size="16" />
        <label>
          <span>Agent</span>
          <select :value="domain" :disabled="busy" @change="changeDomain">
            <option v-for="item in domains" :key="item.id" :value="item.id">{{ item.label }} · {{ item.subtitle }}</option>
          </select>
        </label>
      </div>

      <div class="runtime-status" :class="`is-${health}`">
        <i />
        <div><strong>{{ health === 'ready' ? 'Runtime connected' : health === 'connecting' ? 'Connecting' : 'Runtime unavailable' }}</strong><span>{{ journey?.runtime.model ?? 'Gemini + PostgreSQL' }}</span></div>
      </div>
    </header>

    <main class="workspace">
      <ConversationPane
        :key="sessionId ?? 'initial'"
        :domain="domain"
        :turns="turns"
        :live-turn="liveTurn"
        :selected-turn-id="selectedTurnId"
        :busy="busy || sessionId === null"
        :can-reset="!busy && health !== 'connecting'"
        :strategy="strategy"
        :send="runMessage"
        @strategy="setStrategy"
        @select-turn="selectTurn"
        @reset="newConversation()"
      />

      <section class="trace-workspace">
        <div v-if="error !== null" class="error-banner" role="alert">
          <CircleStop :size="17" />
          <div><strong>Runtime notice</strong><span>{{ error }}</span></div>
          <button type="button" :disabled="busy" @click="boot(domain)">Refresh</button>
        </div>

        <template v-if="events.length > 0">
          <div class="objective-bar">
            <div class="objective-copy">
              <span class="eyebrow">Current objective</span>
              <h1>{{ objective }}</h1>
              <div class="objective-status" :class="`is-${objectiveState.replaceAll(' ', '-')}`">
                <i />{{ objectiveState }}
              </div>
            </div>
            <div class="objective-progress" :style="{ '--progress': `${progress}%` }">
              <div><strong>{{ progress }}%</strong><span>trace explored</span></div>
              <svg viewBox="0 0 48 48" aria-hidden="true">
                <circle cx="24" cy="24" r="20" />
                <circle class="progress-ring" cx="24" cy="24" r="20" />
              </svg>
            </div>
          </div>

          <div class="execution-spine" aria-label="Execution stages">
            <div v-for="(meta, id) in stageMeta" :key="id" :class="{ 'is-active': activeStage === id }">
              <span>{{ meta.index }}</span><strong>{{ meta.label }}</strong>
            </div>
          </div>

          <div class="trace-toolbar">
            <div class="trace-summary">
              <span><Activity :size="14" /><b>{{ events.length }}</b> events</span>
              <span><Sparkles :size="14" /><b>{{ modelCalls }}</b> model calls</span>
              <span><Layers3 :size="14" /><b>{{ uniqueCapabilities }}</b> capabilities</span>
              <span><Gauge :size="14" /><b>{{ turnDuration }}</b> elapsed</span>
            </div>
            <div class="playback-controls">
              <button type="button" title="Restart trace" @click="restartReplay"><RotateCcw :size="15" /></button>
              <button type="button" title="Previous event" @click="step(-1)"><ChevronLeft :size="17" /></button>
              <button class="play-button" type="button" :title="isPlaying ? 'Pause replay' : 'Replay trace'" @click="toggleReplay">
                <Pause v-if="isPlaying" :size="15" /><Play v-else :size="15" />
                {{ isPlaying ? 'Pause' : 'Replay' }}
              </button>
              <button type="button" title="Next event" @click="step(1)"><ChevronRight :size="17" /></button>
            </div>
          </div>

          <div class="timeline-scroll">
            <TimelinePane :events="events" :active-sequence="activeSequence" :busy="busy && viewingLiveTurn" @select="selectEvent" />
          </div>
        </template>

        <div v-else class="workspace-empty">
          <KernelHero />
          <h1>Explore a turn</h1>
          <p>Choose an agent and open the Scenario guide in the chat. Send the first message to see which model responded and which capabilities ran.</p>
        </div>
      </section>

      <EventInspector :event="activeEvent" :events="events" :turn="selectedTurn" :facts="visibleFacts" :journey="journey" />
    </main>
  </div>
</template>
