<script setup lang="ts">
import { ref } from "vue";
import { ArrowDownLeft, BookOpen, X } from "@lucide/vue";
import type { Domain } from "../types";

const props = defineProps<{ domain: Domain; prompt: string; hasDraft: boolean; busy: boolean }>();
const emit = defineEmits<{ load: [example: string] }>();
const dialog = ref<HTMLDialogElement | null>(null);

const titles: Record<Domain, string> = {
  commerce: "Commerce · Compare laptops and get a quote",
  travel: "Travel · Compare destinations and plan a trip",
  support: "Support · Troubleshoot a declined payment and open a ticket",
};

function loadPrompt() {
  if (props.hasDraft || props.busy) return;
  dialog.value?.close();
  emit("load", props.prompt);
}
</script>

<template>
  <button class="guide-trigger" lang="en" type="button" data-testid="scenario-guide-open"
    aria-haspopup="dialog" @click="dialog?.showModal()">
    <BookOpen :size="14" aria-hidden="true" /> Scenario guide
  </button>

  <dialog ref="dialog" class="scenario-guide" lang="en" aria-labelledby="scenario-guide-title" data-testid="scenario-guide">
    <header class="guide-header">
      <h2 id="scenario-guide-title">Scenario guide</h2>
      <button class="icon-button" type="button" aria-label="Close guide" data-testid="scenario-guide-close" @click="dialog?.close()">
        <X :size="16" aria-hidden="true" />
      </button>
    </header>
    <div class="guide-content">
      <section class="domain-scenario">
        <h3>{{ titles[domain] }}</h3>
        <p>Choose a different agent in the header to try another scenario.</p>
        <blockquote>{{ prompt }}</blockquote>
        <button class="load-example" type="button" :disabled="hasDraft || busy" data-testid="scenario-guide-load" @click="loadPrompt">
          <ArrowDownLeft :size="15" aria-hidden="true" /> Load first message
        </button>
        <small v-if="hasDraft">Send or clear your draft to load the example.</small>
        <small v-else-if="busy">You can load the example when the message field is ready.</small>

        <h4>After you send the first message</h4>
        <ol v-if="domain === 'commerce'">
          <li>Open <strong>Plan governed</strong> in the trace. Look for <code>commerce.search-products</code> followed by <code>commerce.compare-products</code>. Check the prices of the first two laptops in <strong>Product comparison</strong> against the product list.</li>
          <li>Select <strong>Nimbus Pro 14</strong> and send "Create a quote for two units." When the agent asks for confirmation, reply "Yes, create that quote." Check the quantity and total in <strong>Quote</strong>.</li>
        </ol>
        <ol v-else-if="domain === 'travel'">
          <li>Find <strong>Lisbon</strong> and <strong>Porto</strong> in the results. Open <strong>Plan governed</strong> to see the search and comparison steps. Compare the nightly rates in <strong>Destination comparison</strong>.</li>
          <li>Select <strong>Lisbon</strong> and send "Create an itinerary for June 10 through June 14, 2027." Confirm when prompted, then check the destination and dates in <strong>Itinerary</strong>.</li>
        </ol>
        <ol v-else>
          <li>Open <strong>Capability completed</strong> to see the <code>support.search-knowledge</code> lookup. In <strong>Knowledge reduced</strong>, expand <strong>Value and evidence</strong> for <code>support.knowledge-answer</code>. Compare the steps in the <strong>Declined card</strong> article with the agent's reply.</li>
          <li>Send "Prepare a ticket titled Declined payment. The payment still fails after I checked my balance and billing address." Then send "Submit the ticket." Confirm when prompted and ask "What is the status of my ticket?" Check the reply against the <strong>Support ticket</strong> card.</li>
        </ol>
      </section>

      <details data-testid="scenario-guide-strategies">
        <summary>Compare the two selection strategies</summary>
        <ol>
          <li>Select <strong>New conversation</strong> (+). Turn off <strong>Use decision models</strong>, then load and send this guide's first message. Save the session URL so you can return to its trace.</li>
          <li>Start another conversation with the same agent and turn on <strong>Use decision models</strong>. Send the same first message. To compare later turns, repeat the same messages, choices, and attachments in order.</li>
          <li>In each trace, open <strong>Model returned</strong> for <code>capability.select</code>. Compare the model and duration. Check the planned steps in <strong>Plan governed</strong> and the operations that ran in <strong>Capability completed</strong>.</li>
        </ol>
      </details>

      <details data-testid="scenario-guide-images">
        <summary>Inspect an attached image</summary>
        <p>With any agent, select <strong>Attach</strong> and choose a screenshot with a readable message. You can attach up to three JPEG, PNG, or WebP images, up to 4 MiB each.</p>
        <p>Ask "What message appears in the screenshot?" Look for <code>media.inspect</code> in the trace and compare the reply with the screenshot in <strong>Images</strong>.</p>
      </details>

      <details v-if="domain === 'commerce'" data-testid="scenario-guide-ambiguity">
        <summary>Try an ambiguous reference</summary>
        <p>Start a new commerce conversation and send "Compare the first one with the other one." See what the agent asks you to clarify. Then send this guide's first message and see how the comparison changes once the agent has a product list.</p>
      </details>
      <footer>
        <a href="https://simtlix.github.io/intention-kernel/development/examples.html" target="_blank" rel="noopener noreferrer">See all four scenarios in the kernel documentation&nbsp;↗</a>
      </footer>
    </div>
  </dialog>
</template>

<style scoped>
.guide-trigger, .load-example {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border: 1px solid var(--line-strong);
  background: var(--surface-2);
  color: var(--text);
  cursor: pointer;
  font-weight: 600;
}
.guide-trigger { height: 32px; padding: 0 8px; font-size: 11px; }
.guide-trigger svg { color: var(--mint); }
.guide-trigger:hover, .load-example:hover:enabled { border-color: var(--mint); }
.scenario-guide {
  width: min(570px, calc(100vw - 24px));
  max-height: min(78vh, 780px);
  padding: 0;
  overflow: auto;
  color: var(--text);
  background: var(--surface);
  border: 1px solid var(--line-strong);
  box-shadow: 0 16px 64px #0008;
}
.scenario-guide::backdrop { background: rgb(3 7 13 / 76%); }
.guide-header {
  position: sticky;
  top: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 22px;
  border-bottom: 1px solid var(--line);
  background: var(--surface);
}
.guide-header h2 { margin: 0; font-size: 18px; }
.guide-content { padding: 18px 22px; font-size: 13px; line-height: 1.55; }
.guide-content h3 { margin: 0; font-size: 16px; }
.guide-content p { margin: 6px 0 12px; color: var(--muted); }
.guide-content blockquote {
  margin: 14px 0 10px;
  padding: 10px 12px;
  border-left: 2px solid var(--mint);
  background: var(--mint-soft);
}
.load-example { padding: 7px 11px; font-size: 12px; }
.load-example:disabled { opacity: .5; cursor: default; }
.domain-scenario small { display: block; margin-top: 6px; color: var(--muted); }
.guide-content h4 { margin: 18px 0 4px; font-size: 13px; }
.guide-content ol { padding-left: 20px; margin: 6px 0 16px; color: var(--muted); }
.guide-content li + li { margin-top: 6px; }
.guide-content li::marker { color: var(--mint); }
.guide-content strong, .guide-content code { color: var(--text); }
.guide-content details { border-top: 1px solid var(--line); }
.guide-content summary { padding: 11px 0; cursor: pointer; font-weight: 600; }
.guide-content summary:focus-visible { outline: 2px solid var(--mint); }
.guide-content footer { padding-top: 12px; border-top: 1px solid var(--line); }
.guide-content a { color: var(--mint); text-underline-offset: 3px; }
</style>
