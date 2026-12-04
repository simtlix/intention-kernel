<script setup lang="ts">
import { Braces, BrainCircuit, Check, CircleEllipsis, Database, GitBranch, LockKeyhole, MessageSquareText, Play, PlugZap, ShieldCheck } from "@lucide/vue";

import { eventHighlights, modelTask, presentation, stageMeta, type TraceStage } from "../trace";
import type { KernelEvent } from "../types";

defineProps<{
  events: readonly KernelEvent[];
  activeSequence: number;
  busy: boolean;
}>();

const emit = defineEmits<{ select: [sequence: number] }>();

const icons: Record<TraceStage, typeof MessageSquareText> = {
  entry: MessageSquareText,
  context: Database,
  interpret: BrainCircuit,
  plan: GitBranch,
  execute: PlugZap,
  learn: Braces,
  respond: ShieldCheck,
  commit: LockKeyhole,
};
</script>

<template>
  <div class="timeline" :class="{ 'is-running': busy }">
    <button
      v-for="event in events"
      :key="event.id"
      class="timeline-event"
      :class="{
        'is-active': event.sequence === activeSequence,
        'is-past': event.sequence < activeSequence,
        'is-future': event.sequence > activeSequence,
      }"
      type="button"
      @click="emit('select', event.sequence)"
    >
      <span class="timeline-sequence">{{ String(event.sequence).padStart(2, '0') }}</span>
      <span class="timeline-node" :data-stage="presentation(event).stage">
        <component :is="icons[presentation(event).stage]" :size="18" />
        <Check v-if="event.sequence < activeSequence" class="timeline-check" :size="10" />
      </span>
      <span class="timeline-copy">
        <span class="timeline-meta">
          <b>{{ stageMeta[presentation(event).stage].index }} · {{ stageMeta[presentation(event).stage].label }}</b>
          <i>{{ event.category }}</i>
          <i v-if="modelTask(event) !== null" class="is-model">{{ modelTask(event) }}</i>
          <i v-if="event.stepId !== undefined">step {{ event.stepId.slice(0, 8) }}</i>
        </span>
        <strong>{{ presentation(event).title }}</strong>
        <span class="timeline-detail">{{ presentation(event).detail }}</span>
        <span v-if="eventHighlights(event).length > 0" class="timeline-highlights">
          <span v-for="item in eventHighlights(event).slice(0, 4)" :key="`${item.label}:${item.value}`" :class="item.tone === undefined ? '' : `is-${item.tone}`">
            <small>{{ item.label }}</small>
            {{ item.value }}
          </span>
        </span>
      </span>
      <CircleEllipsis class="timeline-open" :size="18" />
    </button>

    <div v-if="busy" class="timeline-pending">
      <span class="timeline-sequence">··</span>
      <span class="timeline-node" data-stage="interpret"><Play :size="15" /></span>
      <span><strong>Waiting for the next observable event</strong><small>The live trace refreshes while Gemini and capabilities are running.</small></span>
    </div>
  </div>
</template>
