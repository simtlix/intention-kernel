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
import { PRODUCTS, type Product } from "./data.js";

const candidatesFact = factType("commerce.product-candidates");
const selectedFact = factType("commerce.selected-product");
const selectId = capabilityId("commerce.select-product");
const comparisonFact = factType("commerce.product-comparison");
const quoteFact = factType("commerce.quote");
const productReference: FactReference = { type: candidatesFact, version: 1 };

const searchInput = z.strictObject({
  query: z.string().trim().min(1).nullable().default(null),
  category: z.enum(["laptop", "phone", "tablet", "audio"]).nullable().default(null),
  maxPriceUsd: z.number().positive().nullable().default(null),
  desiredFeatures: z.array(z.string().trim().min(1)).max(8).default([]),
});
const productSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  category: z.enum(["laptop", "phone", "tablet", "audio"]),
  priceUsd: z.number(),
  features: z.array(z.string()),
});
const searchOutput = z.strictObject({ criteria: searchInput, products: z.array(productSchema), count: z.number().int() });

const search = defineCapability({
  id: capabilityId("commerce.search-products"),
  version: 1,
  description: "Search the verified product catalog by free-text need, category, maximum USD price and desired features; use for discovery or recommendations, not for selecting a displayed product.",
  input: schemaFromZod(searchInput),
  output: schemaFromZod(searchOutput),
  requires: [],
  provides: [{ type: candidatesFact, version: 1 }],
  invalidates: [{ type: candidatesFact, version: 1 }, { type: selectedFact, version: 1 }, { type: comparisonFact, version: 1 }, { type: quoteFact, version: 1 }],
  effect: "read",
  guidance: {
    whenToUse: ["The user asks to find, list, discover or recommend products."],
    whenNotToUse: ["The user refers to one of the currently displayed candidates."],
    examples: ["Show laptops below 1500 dollars", "Recommend something portable with a long battery"],
  },
  execute(context, input) {
    const terms = unique(input.desiredFeatures).flatMap((term) => normalize(term).split(/\s+/)).filter((term) => term.length > 2);
    const queryTerms = input.category === null && terms.length === 0
      ? normalize(input.query ?? "").split(/\s+/).filter((term) => term.length > 2)
      : [];
    const products = PRODUCTS.filter((product) =>
      (input.category === null || product.category === input.category) &&
      (input.maxPriceUsd === null || product.priceUsd <= input.maxPriceUsd) &&
      (terms.length === 0 || terms.some((term) => normalize(`${product.name} ${product.category} ${product.features.join(" ")}`).includes(term))) &&
      (queryTerms.length === 0 || queryTerms.some((term) => normalize(`${product.name} ${product.category} ${product.features.join(" ")}`).includes(term))),
    ).slice(0, 8);
    const evidence = newEvidenceId("commerce-search");
    const output = { criteria: input, products, count: products.length };
    return Promise.resolve({
      status: "completed" as const,
      output,
      facts: [{ type: candidatesFact, version: 1, value: products, evidenceIds: [evidence], dependsOn: [] }],
      evidence: [{ id: evidence, source: "external" as const, content: catalogEvidence(products), data: output }],
      artifacts: [{ id: `products:${evidence}`, kind: "product-list", data: products }],
      ...catalogChoice(context, products, selectId, selectedFact, "Which product would you like to select?"),
    });
  },
});

const selectInput = z.strictObject({ position: z.number().int().positive().nullable().default(null), productId: z.string().trim().min(1).nullable().default(null) });
const selectOutput = z.strictObject({ selected: productSchema });
const select = defineCapability({
  id: selectId,
  version: 1,
  description: "Select exactly one current product candidate. Normalize a positional phrase to a one-based position, or resolve a displayed product name to its exact productId; provide the other field as null.",
  input: schemaFromZod(selectInput),
  output: schemaFromZod(selectOutput),
  requires: [{ type: candidatesFact, version: 1, description: "A current product candidate list" }],
  provides: [{ type: selectedFact, version: 1 }],
  invalidates: [{ type: selectedFact, version: 1 }, { type: quoteFact, version: 1 }],
  effect: "read",
  guidance: {
    whenToUse: ["The user chooses or positively identifies one candidate from the current list."],
    whenNotToUse: ["The user asks for more or different products without choosing one."],
    examples: ["The second one", "I choose Nimbus Pro 14"],
  },
  execute(context, input) {
    const candidates = requireFact<readonly Product[]>(context.facts, candidatesFact);
    const selected = resolveCatalogItem(candidates, input.position, input.productId, context);
    if (selected === null) return Promise.resolve({ status: "failed" as const, issue: { code: "PRODUCT_REFERENCE_NOT_UNIQUE", message: "The product reference did not identify exactly one current candidate.", retryable: false } });
    const evidence = newEvidenceId("commerce-selection");
    return Promise.resolve({
      status: "completed" as const,
      output: { selected },
      ...(context.turn.interaction?.kind === "choice" ? { interaction: null } : {}),
      facts: [{ type: selectedFact, version: 1, value: selected, evidenceIds: [evidence], dependsOn: [productReference] }],
      evidence: [{ id: evidence, source: "capability" as const, content: `${selected.name} was selected from the current product candidates at USD ${String(selected.priceUsd)}.`, data: selected }],
      artifacts: [],
    });
  },
});

const compareInput = z.strictObject({
  positions: z.array(z.number().int().positive()).max(4).nullable().default(null),
  productIds: z.array(z.string().trim().min(1)).max(4).nullable().default(null),
});
const comparisonItem = z.strictObject({ product: productSchema, summary: z.string() });
const compareOutput = z.strictObject({ comparison: z.array(comparisonItem).min(2) });
const compare = defineCapability({
  id: capabilityId("commerce.compare-products"),
  version: 1,
  description: "Compare two to four current products. Normalize positional phrases to one-based positions and displayed names to exact productIds; it can depend on a search requested in the same message.",
  input: schemaFromZod(compareInput),
  output: schemaFromZod(compareOutput),
  requires: [{ type: candidatesFact, version: 1, description: "A current product candidate list" }],
  provides: [{ type: comparisonFact, version: 1 }],
  invalidates: [{ type: comparisonFact, version: 1 }],
  effect: "read",
  execute(context, input) {
    const candidates = requireFact<readonly Product[]>(context.facts, candidatesFact);
    const resolved = [
      ...(input.positions ?? []).map((position) => resolveCatalogItem(candidates, position, null)),
      ...(input.productIds ?? []).map((productId) => resolveCatalogItem(candidates, null, productId)),
    ];
    if (resolved.some((product) => product === null)) return Promise.resolve({ status: "failed" as const, issue: { code: "COMPARISON_REFERENCE_NOT_UNIQUE", message: "Every comparison reference must identify one current candidate.", retryable: false } });
    const products = unique(resolved.filter((product): product is Product => product !== null));
    if (products.length < 2) return Promise.resolve({ status: "failed" as const, issue: { code: "COMPARISON_REQUIRES_DISTINCT_PRODUCTS", message: "Choose at least two distinct products to compare.", retryable: false } });
    const comparison = products.map((product) => ({ product, summary: `${product.name}: USD ${String(product.priceUsd)}; ${product.features.join(", ")}.` }));
    const evidence = newEvidenceId("commerce-comparison");
    return Promise.resolve({
      status: "completed" as const,
      output: { comparison },
      facts: [{ type: comparisonFact, version: 1, value: comparison, evidenceIds: [evidence], dependsOn: [productReference] }],
      evidence: [{ id: evidence, source: "capability" as const, content: comparison.map((item) => item.summary).join(" "), data: comparison }],
      artifacts: [{ id: `comparison:${evidence}`, kind: "product-comparison", data: comparison }],
    });
  },
});

const quoteInput = z.strictObject({ quantity: z.number().int().min(1).max(100) });
const quoteOutput = z.strictObject({ id: z.uuid(), productId: z.string(), productName: z.string(), quantity: z.number().int(), unitPrice: z.number(), total: z.number() });
const createQuote = defineCapability({
  id: capabilityId("commerce.create-quote"),
  version: 1,
  description: "Create and persist a price quote for the selected product and explicit quantity; this changes state and always requires user confirmation.",
  input: schemaFromZod(quoteInput),
  output: schemaFromZod(quoteOutput),
  requires: [{ type: selectedFact, version: 1, description: "One selected product" }],
  provides: [{ type: quoteFact, version: 1 }],
  invalidates: [{ type: quoteFact, version: 1 }],
  effect: "write",
  confirmation: "required",
  guidance: {
    whenToUse: ["The user asks to create or save a quote and supplies the quantity."],
    whenNotToUse: ["The user only asks what a product costs."],
    examples: ["Create a quote for two units"],
  },
  async execute(context, input) {
    const product = requireFact<Product>(context.facts, selectedFact);
    const repository = requirePort<ShowcaseRepository>(context, "repository");
    const { value: quote } = await context.runEffect(context.turn.interaction?.id ?? context.intention.id, () => repository.createCommerceQuote(context.execution.threadId, {
      productId: product.id,
      productName: product.name,
      quantity: input.quantity,
      unitPrice: product.priceUsd,
    }));
    const evidence = newEvidenceId("commerce-quote");
    return {
      status: "completed" as const,
      output: quote,
      facts: [{ type: quoteFact, version: 1, value: quote, evidenceIds: [evidence], dependsOn: [{ type: selectedFact, version: 1 }] }],
      evidence: [{ id: evidence, source: "external" as const, content: `Quote ${quote.id} was created for ${String(quote.quantity)} ${quote.productName} at USD ${String(quote.unitPrice)} each, total USD ${String(quote.total)}.`, data: quote }],
      artifacts: [{ id: quote.id, kind: "commerce-quote", data: quote }],
    };
  },
});

export const commerceAgent = defineAgent({
  id: agentId("showcase.commerce"),
  version: 1,
  identity: "A concise, helpful commerce advisor. Use only the verified catalog and advance naturally from discovery to comparison, selection and an explicitly confirmed quote.",
  capabilities: [search, select, compare, createQuote],
  policies: [],
  modelPolicy: {},
});

function catalogEvidence(products: readonly Product[]): string {
  if (products.length === 0) return "The verified commerce catalog returned no products for the requested criteria.";
  return `The verified commerce catalog returned ${String(products.length)} products: ${products.map((product) => `${product.name} (${product.category}) at USD ${String(product.priceUsd)}, features: ${product.features.join(", ")}`).join("; ")}.`;
}
