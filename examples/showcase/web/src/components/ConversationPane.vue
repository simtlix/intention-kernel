<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { ArrowUp, ImagePlus, MessageSquareText, Plus, Sparkles, X } from "@lucide/vue";

import type { ComposerInput, Domain, Interaction, JourneyTurn, LiveTurn, SelectionStrategy } from "../types";
import { readString } from "../trace";
import ScenarioGuide from "./ScenarioGuide.vue";
import TurnArtifacts from "./TurnArtifacts.vue";

const props = defineProps<{
  domain: Domain;
  turns: readonly JourneyTurn[];
  liveTurn: LiveTurn | null;
  selectedTurnId: string | null;
  busy: boolean;
  canReset: boolean;
  strategy: SelectionStrategy;
  send: (message: ComposerInput) => Promise<boolean>;
}>();

const emit = defineEmits<{
  strategy: [value: SelectionStrategy];
  selectTurn: [turnId: string];
  reset: [];
}>();

const draft = ref("");
const messageInput = ref<HTMLTextAreaElement | null>(null);
const scroll = ref<HTMLElement | null>(null);
const pending = ref<readonly { file: File; url: string }[]>([]);
const fileInput = ref<HTMLInputElement | null>(null);
const fileError = ref("");
const sending = ref(false);
const disabled = computed(() => props.busy || sending.value);
const selectorModels = computed(() => {
  const turns = props.liveTurn ? [...props.turns, props.liveTurn] : props.turns;
  return new Map(turns.map(turn => {
    const completed = turn.events.find(event => event.type === "model.completed" && readString(event.data, "task") === "capability.select");
    return [turn.turnId, readString(completed?.data, "model")];
  }));
});
const activeChoice = computed(() => props.turns.at(-1)?.result.checkpoint.interaction);
const choices = computed(() => {
  const byInteraction = new Map<string, { turnId: string; interaction: Interaction }>();
  for (const turn of props.turns) {
    const interaction = turn.result.response.interaction;
    if (interaction?.kind === "choice") byInteraction.set(interaction.id, { turnId: turn.turnId, interaction });
  }
  const last = props.turns.at(-1);
  if (last && activeChoice.value?.kind === "choice") {
    byInteraction.set(activeChoice.value.id, { turnId: last.turnId, interaction: activeChoice.value });
  }
  const byTurn = new Map<string, Interaction[]>();
  for (const { turnId, interaction } of byInteraction.values()) {
    byTurn.set(turnId, [...byTurn.get(turnId) ?? [], interaction]);
  }
  return byTurn;
});

const prompts: Record<Domain, readonly [string, string]> = {
  commerce: [
    "Find laptops up to $1,500 and compare the first two.",
    "Show me tablets up to $800.",
  ],
  travel: [
    "Find destinations in Portugal up to $150 per night and compare the first two.",
    "Find destinations in Argentina up to $120 per night.",
  ],
  support: [
    "I see a 'card declined' error at checkout. What should I try?",
    "Prepare a support ticket titled 'Payment declined'. My payment still fails after I checked my balance and billing address.",
  ],
};

const suggestions = computed(() => prompts[props.domain]);

async function loadExample(prompt: string) {
  if (draft.value.length > 0 || disabled.value) return;
  draft.value = prompt;
  await nextTick();
  messageInput.value?.focus();
}

watch(() => [props.turns.length, props.liveTurn?.events.length], async () => {
  await nextTick();
  if (scroll.value !== null) scroll.value.scrollTop = scroll.value.scrollHeight;
});

onBeforeUnmount(clearFiles);

function clearFiles() {
  for (const item of pending.value) URL.revokeObjectURL(item.url);
  pending.value = [];
}

function addFiles(event: Event) {
  const input = event.target as HTMLInputElement;
  const incoming = Array.from(input.files ?? []);
  input.value = "";
  if (incoming.length === 0) return;
  fileError.value = "";
  if (pending.value.length + incoming.length > 3) {
    fileError.value = "Attach up to three images per turn.";
    return;
  }
  const invalid = incoming.find(file => !["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size === 0 || file.size > 4 * 1024 * 1024);
  if (invalid) {
    fileError.value = `${invalid.name}: use a JPEG, PNG or WebP image up to 4 MiB.`;
    return;
  }
  pending.value = [...pending.value, ...incoming.map(file => ({ file, url: URL.createObjectURL(file) }))];
}

function removeFile(url: string) {
  pending.value = pending.value.filter(item => item.url !== url);
  URL.revokeObjectURL(url);
  fileError.value = "";
}

async function submit(choice?: { interactionId: string; optionId: string; label: string }) {
  const value = draft.value.trim();
  if (disabled.value || (!choice && !value && !pending.value.length)) return;
  sending.value = true;
  fileError.value = "";
  try {
    const sent = await props.send({
      text: value || choice?.label || "", files: pending.value.map(item => item.file),
      ...(choice ? { selection: { interactionId: choice.interactionId, optionId: choice.optionId } } : {}),
    });
    if (sent) { draft.value = ""; clearFiles(); }
  } finally {
    sending.value = false;
  }
}
</script>

<template>
  <aside class="conversation-pane">
    <div class="pane-heading">
      <div>
        <span class="eyebrow">Conversation</span>
        <h2>Messages</h2>
      </div>
      <div class="conversation-actions">
        <ScenarioGuide :domain="domain" :prompt="suggestions[0]" :has-draft="draft.length > 0" :busy="disabled" @load="loadExample" />
        <button class="icon-button" type="button" data-testid="new-conversation" :disabled="!canReset" aria-label="New conversation" title="New conversation" @click="emit('reset')">
          <Plus :size="17" />
        </button>
      </div>
    </div>

    <div ref="scroll" class="conversation-scroll">
      <div v-if="turns.length === 0 && liveTurn === null" class="conversation-empty">
        <span class="empty-mark"><MessageSquareText :size="21" /></span>
        <h3>Give the agent an objective</h3>
        <p>Every model call, governed decision, capability, fact and evidence record will appear as it happens.</p>
        <div class="prompt-list">
          <button v-for="prompt in suggestions" :key="prompt" type="button" :disabled="draft.length > 0 || disabled" @click="loadExample(prompt)">
            <Sparkles :size="14" />
            <span>{{ prompt }}</span>
          </button>
        </div>
      </div>

      <article
        v-for="(turn, index) in turns"
        :key="turn.turnId"
        class="conversation-turn"
        :class="{ 'is-selected': selectedTurnId === turn.turnId }"
      >
        <button class="turn-transcript" type="button" :aria-label="`Inspect turn ${index + 1}`" @click="emit('selectTurn', turn.turnId)">
          <span class="turn-number">TURN {{ String(index + 1).padStart(2, '0') }} <span class="strategy-name">{{ turn.strategy === 'decision' ? 'Decision' : 'Traditional' }}</span>
            <span v-if="selectorModels.get(turn.turnId)" class="selector-model" data-testid="selector-model" title="Model that served capability.select">{{ selectorModels.get(turn.turnId) }}</span>
          </span>
          <span v-if="turn.message" class="bubble bubble--user">{{ turn.message }}</span>
          <span v-if="turn.attachments?.length" class="turn-attachments">
            <img v-for="image in turn.attachments" :key="image.id" :src="image.url" :alt="image.name" :title="image.name" loading="lazy" />
          </span>
          <span class="bubble bubble--agent">{{ turn.result.response.message }}</span>
          <span class="turn-outcome">
          <i :class="{ 'is-grounded': turn.result.response.grounded }" />
          {{ turn.events.length }} events · {{ turn.result.checkpoint.facts.length }} facts
          </span>
        </button>
        <TurnArtifacts :artifacts="turn.result.response.artifacts" />
        <div v-for="interaction in choices.get(turn.turnId)" :key="interaction.id" class="choice-container">
          <div v-if="interaction.options?.length" class="choice-actions" role="group" :aria-label="interaction.goal">
            <button v-for="option in interaction.options" :key="option.id" type="button" data-testid="choice-option" :data-option-id="option.id"
              :disabled="disabled || activeChoice?.id !== interaction.id || turns.at(-1)?.turnId !== turn.turnId"
              @click="submit({ interactionId: interaction.id, optionId: option.id, label: option.label })">
              {{ option.label }}
            </button>
          </div>
        </div>
      </article>

      <button
        v-if="liveTurn !== null"
        class="conversation-turn is-selected is-live"
        type="button"
        @click="emit('selectTurn', liveTurn.turnId)"
      >
        <span class="turn-number">LIVE TURN <span class="strategy-name">{{ liveTurn.strategy === 'decision' ? 'Decision' : 'Traditional' }}</span>
          <span v-if="selectorModels.get(liveTurn.turnId)" class="selector-model" data-testid="selector-model" title="Model that served capability.select">{{ selectorModels.get(liveTurn.turnId) }}</span>
        </span>
        <span v-if="liveTurn.message" class="bubble bubble--user">{{ liveTurn.message }}</span>
        <span class="thinking-line" :class="{ 'is-failed': !busy }"><i /><span>{{ busy ? 'Agent is working' : 'Turn stopped safely' }}</span><b>{{ liveTurn.events.length }} events</b></span>
      </button>
    </div>

    <div class="composer-controls">
      <label class="strategy-switch">
        <span>Use decision models</span>
        <input type="checkbox" role="switch" data-testid="decision-model-switch" :checked="strategy === 'decision'" :disabled="disabled"
          @change="emit('strategy', ($event.target as HTMLInputElement).checked ? 'decision' : 'traditional')" />
        <span class="switch-track" aria-hidden="true"></span>
      </label>
    </div>
    <form class="composer" data-testid="message-composer" @submit.prevent="submit()">
      <div v-if="pending.length" class="pending-files">
        <div v-for="item in pending" :key="item.url" class="pending-file">
          <img :src="item.url" :alt="item.file.name" :title="item.file.name" />
          <button type="button" :disabled="disabled" :aria-label="`Remove ${item.file.name}`" @click="removeFile(item.url)"><X :size="12" /></button>
        </div>
      </div>
      <textarea
        ref="messageInput"
        v-model="draft"
        rows="2"
        :disabled="disabled"
        aria-label="Message" data-testid="message-text"
        placeholder="Describe an objective or continue the conversation…"
        @keydown.enter.exact.prevent="submit()"
      />
      <button type="submit" data-testid="send-message" :disabled="disabled || (!draft.trim() && !pending.length)" aria-label="Send message">
        <ArrowUp :size="18" />
      </button>
      <div class="composer-footer">
        <input ref="fileInput" data-testid="image-files" aria-label="Choose images" type="file" multiple accept="image/jpeg,image/png,image/webp" hidden @change="addFiles">
        <button type="button" data-testid="attach-images" :disabled="disabled || pending.length >= 3" aria-label="Attach images" title="Attach up to 3 images" @click="fileInput?.click()"><ImagePlus :size="15" /> Attach</button>
        <span>{{ pending.length ? `${pending.length}/3 images` : 'Enter to send' }}</span>
      </div>
      <p v-if="fileError" class="composer-error" role="alert">{{ fileError }}</p>
    </form>
  </aside>
</template>

<style scoped>
.conversation-actions { display: flex; align-items: center; gap: 5px; }
.prompt-list button:disabled { opacity: .55; cursor: default; transform: none; }
</style>
