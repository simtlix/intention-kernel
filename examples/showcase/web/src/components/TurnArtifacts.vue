<script setup lang="ts">
import { computed } from "vue";
import { asRecord } from "../trace";
import type { TurnResponse } from "../types";

const props = defineProps<{ artifacts: TurnResponse["artifacts"] }>();
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const titles: Readonly<Record<string, string>> = {
  "image-gallery": "Images", "product-list": "Products", "product-comparison": "Product comparison",
  "destination-list": "Destinations", "destination-comparison": "Destination comparison",
  "travel-itinerary": "Itinerary", "commerce-quote": "Quote", "support-ticket": "Support ticket",
};

const artifacts = computed(() => Array.from(new Map(props.artifacts.map(artifact => [artifact.id, artifact])).values()));

function safeImageUrl(value: unknown): string | null {
  if (typeof value !== "string" || !URL.canParse(value, window.location.href)) return null;
  const url = new URL(value, window.location.href);
  if (url.origin !== window.location.origin || !["http:", "https:"].includes(url.protocol) ||
    !/^\/sessions\/[^/]+\/attachments\/[^/]+$/u.test(url.pathname)) return null;
  return url.pathname;
}

function images(data: unknown): { id: string; url: string; name: string }[] {
  const list = asRecord(data)["images"];
  if (!Array.isArray(list)) return [];
  const found = new Map<string, { id: string; url: string; name: string }>();
  for (const item of list) {
    const { id, name, url } = asRecord(item);
    const source = safeImageUrl(url);
    if (typeof id === "string" && typeof name === "string" && source !== null) found.set(id, { id, url: source, name });
  }
  return [...found.values()];
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function lines(kind: string, data: unknown): string[] {
  if (Array.isArray(data)) {
    return data.flatMap((item: unknown) => {
      const { name, summary, priceUsd, nightlyUsd } = asRecord(item);
      if (typeof summary === "string") return [summary];
      if (typeof name !== "string") return [];
      if (typeof priceUsd === "number") return [`${name} · ${usd.format(priceUsd)}`];
      if (typeof nightlyUsd === "number") return [`${name} · ${usd.format(nightlyUsd)} / night`];
      return [name];
    });
  }
  const details = asRecord(data);
  if (kind === "commerce-quote" && typeof details["quantity"] === "number" && typeof details["total"] === "number") {
    return [`${text(details["productName"])} × ${details["quantity"]} · ${usd.format(details["total"])}`];
  }
  if (kind === "travel-itinerary") return [text(details["destinationName"]), [text(details["startDate"]), text(details["endDate"])].filter(Boolean).join(" – ")].filter(Boolean);
  if (kind === "support-ticket") return [text(details["subject"]), text(details["status"]), text(details["description"])].filter(Boolean);
  return [text(details["description"]) || text(data)].filter(Boolean);
}
</script>

<template>
  <div v-if="artifacts.length" class="turn-artifacts">
    <section v-for="artifact in artifacts" :key="artifact.id" class="artifact-card">
      <h3>{{ titles[artifact.kind] ?? artifact.kind }}</h3>
      <template v-if="artifact.kind === 'image-gallery'">
        <div class="gallery">
          <figure v-for="image in images(artifact.data)" :key="image.id">
            <img :src="image.url" :alt="image.name" loading="lazy" decoding="async" />
            <figcaption>{{ image.name }}</figcaption>
          </figure>
        </div>
        <p v-if="text(asRecord(artifact.data)['description'])">{{ text(asRecord(artifact.data)['description']) }}</p>
      </template>
      <ul v-else>
        <li v-for="(line, index) in lines(artifact.kind, artifact.data)" :key="index">{{ line }}</li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.turn-artifacts { display: grid; gap: 6px; margin: 5px 0; min-width: 0; }
.artifact-card { padding: 9px; border: 1px solid var(--line); border-left: 2px solid var(--blue); background: var(--surface-2); }
.artifact-card h3 { margin: 0 0 5px; color: var(--blue); font: 500 10px/1.4 "DM Mono", monospace; }
.artifact-card ul { display: grid; gap: 4px; padding: 0; margin: 0; list-style: none; }
.artifact-card li, .artifact-card p { margin: 0; overflow-wrap: anywhere; color: var(--text); font-size: 12px; line-height: 1.5; }
.gallery { display: grid; gap: 6px; grid-template-columns: repeat(auto-fit, minmax(min(74px, 100%), 1fr)); }
.gallery figure { min-width: 0; margin: 0; }
.gallery img { display: block; width: 100%; height: 88px; object-fit: contain; background: var(--bg); }
.gallery figcaption { margin: 4px 0; font-size: 10px; color: var(--muted); overflow-wrap: anywhere; }
</style>
