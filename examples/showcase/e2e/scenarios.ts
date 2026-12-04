import type { Domain } from "../src/runtime.js";

export interface TurnExpectation {
  readonly capabilities?: readonly string[];
  readonly planInputs?: Readonly<Record<string, unknown>>;
  readonly facts?: readonly string[];
  readonly factValues?: Readonly<Record<string, unknown>>;
  readonly interaction?: "none" | "input" | "confirmation" | "choice" | "clarification" | "present";
  readonly writeDelta?: number;
  readonly replayed?: boolean;
}

export interface ScenarioTurn {
  readonly message: string;
  readonly expect: TurnExpectation;
  readonly reusePreviousTurnId?: boolean;
}

export interface E2EScenario {
  readonly id: string;
  readonly domain: Domain;
  readonly purpose: string;
  readonly turns: readonly ScenarioTurn[];
}

export const scenarios: readonly E2EScenario[] = [
  {
    id: "commerce-full-journey",
    domain: "commerce",
    purpose: "Multi-intent discovery, contextual selection, confirmed write and turn replay.",
    turns: [
      {
        message: "Show me laptops under 1500 US dollars and compare the first two options you find.",
        expect: { capabilities: ["commerce.search-products", "commerce.compare-products"], planInputs: { "commerce.search-products": { category: "laptop", maxPriceUsd: 1500 }, "commerce.compare-products": { positions: [1, 2] } }, facts: ["commerce.product-candidates", "commerce.product-comparison"], interaction: "choice", writeDelta: 0 },
      },
      {
        message: "I like the Nimbus Pro 14, select that one.",
        expect: { capabilities: ["commerce.select-product"], factValues: { "commerce.selected-product": { id: "lap-pro-14" } }, interaction: "none", writeDelta: 0 },
      },
      {
        message: "Create a quote for two units.",
        expect: { capabilities: [], planInputs: { "commerce.create-quote": { quantity: 2 } }, facts: ["commerce.selected-product"], interaction: "confirmation", writeDelta: 0 },
      },
      {
        message: "Yes, create that quote.",
        expect: { capabilities: ["commerce.create-quote"], planInputs: { "commerce.create-quote": { quantity: 2 } }, facts: ["commerce.quote"], interaction: "none", writeDelta: 1 },
      },
      {
        message: "This changed payload must return the already committed turn.",
        reusePreviousTurnId: true,
        expect: { facts: ["commerce.quote"], interaction: "none", writeDelta: 0, replayed: true },
      },
    ],
  },
  {
    id: "travel-full-journey",
    domain: "travel",
    purpose: "Grounded recommendation, comparison, reference resolution and confirmed itinerary persistence.",
    turns: [
      {
        message: "Find cultural and food destinations under 170 US dollars per night and compare the first two.",
        expect: { capabilities: ["travel.search-destinations", "travel.compare-destinations"], planInputs: { "travel.search-destinations": { country: null, maxNightlyUsd: 170, interests: ["culture", "food"] }, "travel.compare-destinations": { positions: [1, 2] } }, facts: ["travel.destination-candidates", "travel.destination-comparison"], interaction: "choice", writeDelta: 0 },
      },
      {
        message: "Lisbon sounds best. Select it.",
        expect: { capabilities: ["travel.select-destination"], factValues: { "travel.selected-destination": { id: "lisbon" } }, interaction: "none", writeDelta: 0 },
      },
      {
        message: "Create an itinerary from 2026-11-10 through 2026-11-14.",
        expect: { capabilities: [], planInputs: { "travel.create-itinerary": { startDate: "2026-11-10", endDate: "2026-11-14" } }, facts: ["travel.selected-destination"], interaction: "confirmation", writeDelta: 0 },
      },
      {
        message: "Yes, save the itinerary.",
        expect: { capabilities: ["travel.create-itinerary"], planInputs: { "travel.create-itinerary": { startDate: "2026-11-10", endDate: "2026-11-14" } }, facts: ["travel.itinerary"], interaction: "none", writeDelta: 1 },
      },
    ],
  },
  {
    id: "support-interruption-and-resume",
    domain: "support",
    purpose: "Grounded knowledge, ticket preparation, non-disruptive informational interruption, confirmation and status readback.",
    turns: [
      {
        message: "My card payment was declined. What verified steps should I try?",
        expect: { capabilities: ["support.search-knowledge"], facts: ["support.knowledge-answer"], interaction: "none", writeDelta: 0 },
      },
      {
        message: "Prepare a support ticket. Subject: Checkout payment failure. Description: Checkout still rejects my valid card after I verified the billing address and available funds.",
        expect: { capabilities: ["support.prepare-ticket"], facts: ["support.ticket-draft"], interaction: "none", writeDelta: 0 },
      },
      {
        message: "Submit the prepared ticket.",
        expect: { capabilities: [], facts: ["support.ticket-draft"], interaction: "confirmation", writeDelta: 0 },
      },
      {
        message: "Before that, how long do approved refunds take?",
        expect: { capabilities: ["support.search-knowledge"], facts: ["support.ticket-draft", "support.knowledge-answer"], interaction: "confirmation", writeDelta: 0 },
      },
      {
        message: "Yes, now submit the ticket we prepared.",
        expect: { capabilities: ["support.create-ticket"], facts: ["support.ticket"], interaction: "none", writeDelta: 1 },
      },
      {
        message: "What is the current status of that ticket?",
        expect: { capabilities: ["support.get-ticket-status"], facts: ["support.ticket-status"], interaction: "none", writeDelta: 0 },
      },
    ],
  },
  {
    id: "unsupported-conversation",
    domain: "commerce",
    purpose: "Natural grounded conversation when no business capability should execute.",
    turns: [
      {
        message: "Hello there!",
        expect: { capabilities: [], interaction: "none", writeDelta: 0 },
      },
      {
        message: "That sounds good, thanks.",
        expect: { capabilities: [], interaction: "none", writeDelta: 0 },
      },
    ],
  },
  {
    id: "ambiguous-reference",
    domain: "commerce",
    purpose: "Ask instead of guessing when a reference cannot be grounded in current candidates.",
    turns: [
      {
        message: "Compare the first one with the other one.",
        expect: { capabilities: [], interaction: "present", writeDelta: 0 },
      },
    ],
  },
];
