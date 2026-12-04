export interface Product {
  readonly id: string;
  readonly name: string;
  readonly category: "laptop" | "phone" | "tablet" | "audio";
  readonly priceUsd: number;
  readonly features: readonly string[];
}

export const PRODUCTS: readonly Product[] = Object.freeze([
  { id: "lap-air-13", name: "Nimbus Air 13", category: "laptop", priceUsd: 999, features: ["lightweight", "14-hour battery", "student"] },
  { id: "lap-pro-14", name: "Nimbus Pro 14", category: "laptop", priceUsd: 1499, features: ["32 GB RAM", "developer", "OLED"] },
  { id: "lap-work-15", name: "Atlas Work 15", category: "laptop", priceUsd: 1299, features: ["numeric keyboard", "business", "all-day battery"] },
  { id: "lap-game-16", name: "Vortex Play 16", category: "laptop", priceUsd: 1899, features: ["gaming", "RTX graphics", "high refresh"] },
  { id: "phone-mini", name: "Orbit Mini", category: "phone", priceUsd: 499, features: ["compact", "5G", "wireless charging"] },
  { id: "phone-photo", name: "Orbit Camera Pro", category: "phone", priceUsd: 899, features: ["telephoto", "5G", "night photography"] },
  { id: "phone-endure", name: "Terra Endure", category: "phone", priceUsd: 649, features: ["two-day battery", "rugged", "5G"] },
  { id: "tablet-create", name: "Canvas Create 12", category: "tablet", priceUsd: 799, features: ["stylus", "OLED", "creative work"] },
  { id: "tablet-family", name: "Canvas Family 10", category: "tablet", priceUsd: 399, features: ["parental controls", "four speakers", "family"] },
  { id: "audio-buds", name: "Echo Buds", category: "audio", priceUsd: 149, features: ["noise cancellation", "compact", "8-hour battery"] },
  { id: "audio-studio", name: "Echo Studio", category: "audio", priceUsd: 299, features: ["over-ear", "noise cancellation", "studio sound"] },
  { id: "audio-travel", name: "Echo Travel", category: "audio", priceUsd: 199, features: ["foldable", "noise cancellation", "30-hour battery"] },
]);
