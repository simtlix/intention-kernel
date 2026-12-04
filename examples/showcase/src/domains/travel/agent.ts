import {
  agentId,
  capabilityId,
  defineAgent,
  defineCapability,
  factType,
  type FactReference,
} from "intention-kernel";
import { z } from "zod";

import { schemaFromZod } from "../../kernel/schemaAdapter.js";
import type { ShowcaseRepository } from "../ports.js";
import { catalogChoice, newEvidenceId, normalize, requireFact, requirePort, resolveCatalogItem, unique } from "../shared.js";
import { DESTINATIONS, type Destination } from "./data.js";

const candidatesFact = factType("travel.destination-candidates");
const selectedFact = factType("travel.selected-destination");
const selectId = capabilityId("travel.select-destination");
const comparisonFact = factType("travel.destination-comparison");
const itineraryFact = factType("travel.itinerary");
const candidatesReference: FactReference = { type: candidatesFact, version: 1 };

const destinationSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  country: z.string(),
  nightlyUsd: z.number(),
  styles: z.array(z.string()),
  highlights: z.array(z.string()),
});
const supportedInterest = z.enum(["culture", "food", "coast", "river", "beach", "history", "nature", "adventure", "northern lights", "wildlife", "wine", "mountains"]);
const searchInput = z.strictObject({
  query: z.string().trim().min(1).nullable().default(null),
  country: z.string().trim().min(1).nullable().default(null),
  maxNightlyUsd: z.number().positive().nullable().default(null),
  interests: z.array(supportedInterest).max(8).default([]),
});
const searchOutput = z.strictObject({ criteria: searchInput, destinations: z.array(destinationSchema), count: z.number().int() });

const search = defineCapability({
  id: capabilityId("travel.search-destinations"),
  version: 1,
  description: "Search verified destinations by country, interests, free-text travel needs and maximum nightly USD budget; use for discovery and recommendations.",
  input: schemaFromZod(searchInput),
  output: schemaFromZod(searchOutput),
  requires: [],
  provides: [{ type: candidatesFact, version: 1 }],
  invalidates: [{ type: candidatesFact, version: 1 }, { type: selectedFact, version: 1 }, { type: comparisonFact, version: 1 }, { type: itineraryFact, version: 1 }],
  effect: "read",
  guidance: {
    whenToUse: ["The user wants destination ideas or asks to find a trip matching needs."],
    whenNotToUse: ["The user chooses one already displayed destination."],
    examples: ["Find a cultural food destination under 170 dollars per night"],
  },
  execute(context, input) {
    const terms = unique(input.interests).flatMap((term) => normalize(term).split(/\s+/)).filter((term) => term.length > 2);
    const country = input.country === null ? null : normalize(input.country);
    const queryTerms = country === null && terms.length === 0
      ? normalize(input.query ?? "").split(/\s+/).filter((term) => term.length > 2)
      : [];
    const destinations = DESTINATIONS.filter((destination) =>
      (country === null || normalize(destination.country).includes(country)) &&
      (input.maxNightlyUsd === null || destination.nightlyUsd <= input.maxNightlyUsd) &&
      (terms.length === 0 || terms.some((term) => normalize(`${destination.name} ${destination.country} ${destination.styles.join(" ")} ${destination.highlights.join(" ")}`).includes(term))) &&
      (queryTerms.length === 0 || queryTerms.some((term) => normalize(`${destination.name} ${destination.country} ${destination.styles.join(" ")} ${destination.highlights.join(" ")}`).includes(term))),
    ).slice(0, 6);
    const evidence = newEvidenceId("travel-search");
    const output = { criteria: input, destinations, count: destinations.length };
    return Promise.resolve({
      status: "completed" as const,
      output,
      facts: [{ type: candidatesFact, version: 1, value: destinations, evidenceIds: [evidence], dependsOn: [] }],
      evidence: [{ id: evidence, source: "external" as const, content: destinationEvidence(destinations), data: output }],
      artifacts: [{ id: `destinations:${evidence}`, kind: "destination-list", data: destinations }],
      ...catalogChoice(context, destinations, selectId, selectedFact, "Which destination would you like to select?"),
    });
  },
});

const selectInput = z.strictObject({ position: z.number().int().positive().nullable().default(null), destinationId: z.string().trim().min(1).nullable().default(null) });
const selectOutput = z.strictObject({ selected: destinationSchema });
const select = defineCapability({
  id: selectId,
  version: 1,
  description: "Select one current destination. Normalize a positional phrase to a one-based position, or resolve a displayed destination name to its exact destinationId; provide the other field as null.",
  input: schemaFromZod(selectInput),
  output: schemaFromZod(selectOutput),
  requires: [{ type: candidatesFact, version: 1, description: "A current destination candidate list" }],
  provides: [{ type: selectedFact, version: 1 }],
  invalidates: [{ type: selectedFact, version: 1 }, { type: itineraryFact, version: 1 }],
  effect: "read",
  execute(context, input) {
    const candidates = requireFact<readonly Destination[]>(context.facts, candidatesFact);
    const selected = resolveCatalogItem(candidates, input.position, input.destinationId, context);
    if (selected === null) return Promise.resolve({ status: "failed" as const, issue: { code: "DESTINATION_REFERENCE_NOT_UNIQUE", message: "The reference did not identify exactly one current destination.", retryable: false } });
    const evidence = newEvidenceId("travel-selection");
    return Promise.resolve({
      status: "completed" as const,
      output: { selected },
      ...(context.turn.interaction?.kind === "choice" ? { interaction: null } : {}),
      facts: [{ type: selectedFact, version: 1, value: selected, evidenceIds: [evidence], dependsOn: [candidatesReference] }],
      evidence: [{ id: evidence, source: "capability" as const, content: `${selected.name}, ${selected.country}, was selected from the current destinations at an indicative USD ${String(selected.nightlyUsd)} per night.`, data: selected }],
      artifacts: [],
    });
  },
});

const compareInput = z.strictObject({
  positions: z.array(z.number().int().positive()).max(4).nullable().default(null),
  destinationIds: z.array(z.string().trim().min(1)).max(4).nullable().default(null),
});
const compareOutput = z.strictObject({ comparison: z.array(z.strictObject({ destination: destinationSchema, summary: z.string() })).min(2) });
const compare = defineCapability({
  id: capabilityId("travel.compare-destinations"),
  version: 1,
  description: "Compare two to four current destinations. Normalize positional phrases to one-based positions and displayed names to exact destinationIds; it can depend on a search in the same message.",
  input: schemaFromZod(compareInput),
  output: schemaFromZod(compareOutput),
  requires: [{ type: candidatesFact, version: 1, description: "A current destination candidate list" }],
  provides: [{ type: comparisonFact, version: 1 }],
  invalidates: [{ type: comparisonFact, version: 1 }],
  effect: "read",
  execute(context, input) {
    const candidates = requireFact<readonly Destination[]>(context.facts, candidatesFact);
    const resolved = [
      ...(input.positions ?? []).map((position) => resolveCatalogItem(candidates, position, null)),
      ...(input.destinationIds ?? []).map((destinationId) => resolveCatalogItem(candidates, null, destinationId)),
    ];
    if (resolved.some((destination) => destination === null)) return Promise.resolve({ status: "failed" as const, issue: { code: "COMPARISON_REFERENCE_NOT_UNIQUE", message: "Every comparison reference must identify one current destination.", retryable: false } });
    const destinations = unique(resolved.filter((destination): destination is Destination => destination !== null));
    if (destinations.length < 2) return Promise.resolve({ status: "failed" as const, issue: { code: "COMPARISON_REQUIRES_DISTINCT_DESTINATIONS", message: "Choose at least two distinct destinations to compare.", retryable: false } });
    const comparison = destinations.map((destination) => ({ destination, summary: `${destination.name}: indicative USD ${String(destination.nightlyUsd)} per night; ${destination.styles.join(", ")}.` }));
    const evidence = newEvidenceId("travel-comparison");
    return Promise.resolve({
      status: "completed" as const,
      output: { comparison },
      facts: [{ type: comparisonFact, version: 1, value: comparison, evidenceIds: [evidence], dependsOn: [candidatesReference] }],
      evidence: [{ id: evidence, source: "capability" as const, content: comparison.map((item) => item.summary).join(" "), data: comparison }],
      artifacts: [{ id: `travel-comparison:${evidence}`, kind: "destination-comparison", data: comparison }],
    });
  },
});

const itineraryInput = z.strictObject({ startDate: z.iso.date(), endDate: z.iso.date() });
const itineraryOutput = z.strictObject({ id: z.uuid(), destinationId: z.string(), destinationName: z.string(), startDate: z.iso.date(), endDate: z.iso.date() });
const createItinerary = defineCapability({
  id: capabilityId("travel.create-itinerary"),
  version: 1,
  description: "Create and persist an itinerary for the selected destination and explicit ISO start/end dates; it changes state and requires confirmation.",
  input: schemaFromZod(itineraryInput),
  output: schemaFromZod(itineraryOutput),
  requires: [{ type: selectedFact, version: 1, description: "One selected destination" }],
  provides: [{ type: itineraryFact, version: 1 }],
  invalidates: [{ type: itineraryFact, version: 1 }],
  effect: "write",
  confirmation: "required",
  async execute(context, input) {
    if (input.endDate < input.startDate) return { status: "failed" as const, issue: { code: "INVALID_DATE_RANGE", message: "The itinerary end date must be on or after its start date.", retryable: false } };
    const destination = requireFact<Destination>(context.facts, selectedFact);
    const repository = requirePort<ShowcaseRepository>(context, "repository");
    const { value: itinerary } = await context.runEffect(context.turn.interaction?.id ?? context.intention.id, () => repository.createTravelItinerary(context.execution.threadId, {
      destinationId: destination.id,
      destinationName: destination.name,
      startDate: input.startDate,
      endDate: input.endDate,
    }));
    const evidence = newEvidenceId("travel-itinerary");
    return {
      status: "completed" as const,
      output: itinerary,
      facts: [{ type: itineraryFact, version: 1, value: itinerary, evidenceIds: [evidence], dependsOn: [{ type: selectedFact, version: 1 }] }],
      evidence: [{ id: evidence, source: "external" as const, content: `Itinerary ${itinerary.id} was created for ${itinerary.destinationName} from ${itinerary.startDate} through ${itinerary.endDate}.`, data: itinerary }],
      artifacts: [{ id: itinerary.id, kind: "travel-itinerary", data: itinerary }],
    };
  },
});

export const travelAgent = defineAgent({
  id: agentId("showcase.travel"),
  version: 1,
  identity: "A grounded travel discovery assistant. Recommend and compare only verified destinations, preserve conversational context, and create itineraries only after explicit confirmation.",
  capabilities: [search, select, compare, createItinerary],
  policies: [],
  modelPolicy: {},
});

function destinationEvidence(destinations: readonly Destination[]): string {
  if (destinations.length === 0) return "The verified destination catalog returned no matches for the requested criteria.";
  return `The verified destination catalog returned ${String(destinations.length)} matches: ${destinations.map((destination) => `${destination.name}, ${destination.country}, indicative USD ${String(destination.nightlyUsd)} per night, styles ${destination.styles.join(", ")}, highlights ${destination.highlights.join(", ")}`).join("; ")}.`;
}
