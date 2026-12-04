<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ArrowRight, Braces, CheckCircle2, CircleDot, Copy, Database, ExternalLink, GitCommitHorizontal, Network, ShieldCheck } from "@lucide/vue";

import { asRecord, eventHighlights, json, presentation, readArray } from "../trace";
import type { CapabilityManifest, FactRecord, Journey, JourneyTurn, KernelEvent } from "../types";

const props = defineProps<{
  event: KernelEvent | null;
  events: readonly KernelEvent[];
  turn: JourneyTurn | null;
  facts: readonly FactRecord[];
  journey: Journey | null;
}>();

const tab = ref<"explain" | "data" | "causal">("explain");
const copied = ref(false);

watch(() => props.event?.id, () => {
  tab.value = "explain";
  copied.value = false;
});

const data = computed(() => asRecord(props.event?.data));
const intentions = computed(() => readArray(props.event?.data, "intentions").map(asRecord));
const steps = computed(() => readArray(props.event?.data, "steps").map(asRecord));
const currentCapabilityId = computed(() => {
  const direct = data.value["capabilityId"];
  if (typeof direct === "string") return direct;
  const step = steps.value.find((candidate) => typeof candidate["capabilityId"] === "string");
  return typeof step?.["capabilityId"] === "string" ? step["capabilityId"] : null;
});
const capability = computed<CapabilityManifest | null>(() => props.journey?.agent.capabilities.find((item) => item.id === currentCapabilityId.value) ?? null);
const parent = computed(() => props.events.find((candidate) => candidate.id === props.event?.causationId) ?? null);
const children = computed(() => props.events.filter((candidate) => candidate.causationId === props.event?.id));

async function copyRaw() {
  if (props.event === null) return;
  await navigator.clipboard.writeText(json(props.event));
  copied.value = true;
  window.setTimeout(() => { copied.value = false; }, 1_400);
}
</script>

<template>
  <aside class="inspector-pane">
    <template v-if="event !== null">
      <div class="inspector-heading">
        <div>
          <span class="eyebrow">Selected event · {{ String(event.sequence).padStart(2, '0') }}</span>
          <h2>{{ presentation(event).title }}</h2>
        </div>
        <span class="category-badge">{{ event.category }}</span>
      </div>

      <div class="inspector-tabs" role="tablist">
        <button type="button" :class="{ 'is-active': tab === 'explain' }" @click="tab = 'explain'">Explain</button>
        <button type="button" :class="{ 'is-active': tab === 'data' }" @click="tab = 'data'">All data</button>
        <button type="button" :class="{ 'is-active': tab === 'causal' }" @click="tab = 'causal'">Causality</button>
      </div>

      <div class="inspector-scroll">
        <template v-if="tab === 'explain'">
          <section class="inspector-section is-lead">
            <p>{{ presentation(event).detail }}</p>
            <dl v-if="eventHighlights(event).length > 0" class="inspector-metrics">
              <div v-for="item in eventHighlights(event)" :key="item.label">
                <dt>{{ item.label }}</dt><dd>{{ item.value }}</dd>
              </div>
            </dl>
          </section>

          <section v-if="intentions.length > 0" class="inspector-section">
            <span class="section-title"><CircleDot :size="15" /> Model interpretation</span>
            <article v-for="intention in intentions" :key="String(intention['id'])" class="decision-block">
              <span class="decision-status">{{ intention['resolution'] }}</span>
              <h3>{{ intention['objective'] }}</h3>
              <p v-if="intention['capabilityId']">Proposed capability <code>{{ intention['capabilityId'] }}</code></p>
              <div v-for="evidence in Array.isArray(intention['evidence']) ? intention['evidence'] : []" :key="String(asRecord(evidence)['text'])" class="evidence-quote">
                <q>{{ asRecord(evidence)['text'] }}</q>
                <span>{{ asRecord(evidence)['meaning'] }}</span>
              </div>
              <details v-if="intention['input'] !== null && intention['input'] !== undefined">
                <summary>Proposed structured input</summary>
                <pre>{{ json(intention['input']) }}</pre>
              </details>
            </article>
          </section>

          <section v-if="steps.length > 0" class="inspector-section">
            <span class="section-title"><GitCommitHorizontal :size="15" /> Governed plan</span>
            <article v-for="step in steps" :key="String(step['id'])" class="decision-block">
              <span class="decision-status" :class="{ 'is-good': step['disposition'] === 'execute' }">{{ step['disposition'] }}</span>
              <h3>{{ step['capabilityId'] ?? 'No executable capability' }}</h3>
              <p>{{ asRecord(step['reason'])['message'] }}</p>
              <div v-if="Array.isArray(asRecord(step['reason'])['evidence']) && (asRecord(step['reason'])['evidence'] as unknown[]).length > 0" class="reason-evidence">
                <span v-for="item in asRecord(step['reason'])['evidence'] as unknown[]" :key="String(item)">{{ item }}</span>
              </div>
              <span class="reason-code">{{ asRecord(step['reason'])['code'] }}</span>
              <details v-if="step['input'] !== null && step['input'] !== undefined">
                <summary>Validated input</summary>
                <pre>{{ json(step['input']) }}</pre>
              </details>
            </article>
          </section>

          <section v-if="capability !== null" class="inspector-section">
            <span class="section-title"><Network :size="15" /> Execution boundary</span>
            <div class="execution-chain">
              <div><small>Capability</small><strong>{{ capability.id }}</strong></div>
              <ArrowRight :size="16" />
              <div><small>Port</small><strong>{{ capability.integration.port ?? 'No port required' }}</strong></div>
              <ArrowRight :size="16" />
              <div><small>Adapter</small><strong>{{ capability.integration.adapter }}</strong></div>
            </div>
            <p>{{ capability.description }}</p>
            <div class="contract-row">
              <span><b>{{ capability.effect }}</b> effect</span>
              <span><b>{{ capability.confirmation }}</b> confirmation</span>
            </div>
          </section>

          <section v-if="facts.length > 0" class="inspector-section">
            <span class="section-title"><Database :size="15" /> Knowledge at this point</span>
            <article v-for="fact in facts" :key="`${fact.type}@${fact.version}`" class="fact-item">
              <div><strong>{{ fact.type }}</strong><span>v{{ fact.version }}</span></div>
              <small>Produced by {{ fact.producedBy.capabilityId }}</small>
              <details>
                <summary>Value and evidence</summary>
                <pre>{{ json({ value: fact.value, evidence: fact.evidence, lineage: fact.dependsOn }) }}</pre>
              </details>
            </article>
          </section>

          <section v-if="event.type === 'response.composed' && turn !== null" class="inspector-section">
            <span class="section-title"><ShieldCheck :size="15" /> Grounded response</span>
            <blockquote>{{ turn.result.response.message }}</blockquote>
            <div v-for="claim in turn.result.response.claims" :key="claim.text" class="claim-row">
              <CheckCircle2 :size="14" /><span>{{ claim.text }}</span><small>{{ claim.evidenceIds.length }} citations</small>
            </div>
          </section>
        </template>

        <template v-else-if="tab === 'data'">
          <section class="inspector-section data-section">
            <div class="section-title-row">
              <span class="section-title"><Braces :size="15" /> Complete event envelope</span>
              <button type="button" @click="copyRaw"><Copy :size="13" />{{ copied ? 'Copied' : 'Copy' }}</button>
            </div>
            <pre>{{ json(event) }}</pre>
          </section>
          <section v-if="turn !== null" class="inspector-section data-section">
            <details>
              <summary>Committed turn result</summary>
              <pre>{{ json(turn.result) }}</pre>
            </details>
          </section>
        </template>

        <template v-else>
          <section class="inspector-section causal-map">
            <span class="section-title"><Network :size="15" /> Event lineage</span>
            <div v-if="parent !== null" class="causal-event is-parent">
              <small>Caused by · {{ parent.sequence }}</small><strong>{{ parent.type }}</strong>
            </div>
            <div class="causal-link"><i /><span>causation</span><i /></div>
            <div class="causal-event is-current">
              <small>Selected · {{ event.sequence }}</small><strong>{{ event.type }}</strong>
            </div>
            <template v-if="children.length > 0">
              <div class="causal-link"><i /><span>{{ children.length }} child event{{ children.length === 1 ? '' : 's' }}</span><i /></div>
              <div v-for="child in children" :key="child.id" class="causal-event">
                <small>Next · {{ child.sequence }}</small><strong>{{ child.type }}</strong>
              </div>
            </template>
            <dl class="identity-list">
              <div><dt>Correlation</dt><dd>{{ event.correlationId }}</dd></div>
              <div><dt>Causation</dt><dd>{{ event.causationId ?? 'root event' }}</dd></div>
              <div><dt>Turn</dt><dd>{{ event.turnId }}</dd></div>
              <div><dt>Step</dt><dd>{{ event.stepId ?? 'turn-level' }}</dd></div>
            </dl>
          </section>
        </template>
      </div>
    </template>

    <div v-else-if="journey !== null" class="inspector-overview">
      <div class="inspector-heading">
        <div><span class="eyebrow">Compiled agent</span><h2>{{ journey.agent.id }}</h2></div>
        <span class="category-badge">v{{ journey.agent.version }}</span>
      </div>
      <div class="inspector-scroll">
        <section class="inspector-section is-lead"><p>{{ journey.agent.identity }}</p></section>
        <section class="inspector-section">
          <span class="section-title"><Network :size="15" /> Runtime adapters</span>
          <div class="runtime-stack">
            <div><small>Model</small><strong>{{ journey.runtime.modelAdapter }}</strong><span>{{ journey.runtime.model }}</span></div>
            <div><small>Durability</small><strong>{{ journey.runtime.durabilityAdapter }}</strong><span>checkpoints + effects</span></div>
            <div><small>Events</small><strong>{{ journey.runtime.eventAdapter }}</strong><span>causal outbox</span></div>
            <div><small>Domain port</small><strong>{{ journey.runtime.domainPort }}</strong><span>host-owned adapter</span></div>
          </div>
        </section>
        <section class="inspector-section">
          <span class="section-title"><ExternalLink :size="15" /> Capability allowlist</span>
          <article v-for="item in journey.agent.capabilities" :key="item.id" class="capability-overview">
            <div><strong>{{ item.id }}</strong><span>{{ item.effect }}</span></div>
            <p>{{ item.description }}</p>
            <small>{{ item.requires.length }} required facts · {{ item.provides.length }} published facts · {{ item.confirmation }} confirmation</small>
          </article>
        </section>
      </div>
    </div>
    <div v-else class="inspector-empty">
      <ExternalLink :size="22" /><h2>Connecting to the runtime</h2><p>The compiled agent manifest and its adapters will appear here.</p>
    </div>
  </aside>
</template>
