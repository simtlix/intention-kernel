export interface Destination {
  readonly id: string;
  readonly name: string;
  readonly country: string;
  readonly nightlyUsd: number;
  readonly styles: readonly string[];
  readonly highlights: readonly string[];
}

export const DESTINATIONS: readonly Destination[] = Object.freeze([
  { id: "lisbon", name: "Lisbon", country: "Portugal", nightlyUsd: 145, styles: ["culture", "food", "coast"], highlights: ["Alfama", "Belém", "Sintra day trip"] },
  { id: "porto", name: "Porto", country: "Portugal", nightlyUsd: 120, styles: ["culture", "food", "river"], highlights: ["Ribeira", "Douro Valley", "wine cellars"] },
  { id: "barcelona", name: "Barcelona", country: "Spain", nightlyUsd: 180, styles: ["culture", "food", "beach"], highlights: ["Sagrada Família", "Gothic Quarter", "Barceloneta"] },
  { id: "seville", name: "Seville", country: "Spain", nightlyUsd: 130, styles: ["culture", "food", "history"], highlights: ["Alcázar", "Triana", "Plaza de España"] },
  { id: "reykjavik", name: "Reykjavík", country: "Iceland", nightlyUsd: 250, styles: ["nature", "adventure", "northern lights"], highlights: ["Golden Circle", "Blue Lagoon", "South Coast"] },
  { id: "kyoto", name: "Kyoto", country: "Japan", nightlyUsd: 165, styles: ["culture", "food", "history"], highlights: ["Fushimi Inari", "Arashiyama", "Gion"] },
  { id: "costa-rica", name: "La Fortuna", country: "Costa Rica", nightlyUsd: 140, styles: ["nature", "adventure", "wildlife"], highlights: ["Arenal Volcano", "hot springs", "rainforest"] },
  { id: "mendoza", name: "Mendoza", country: "Argentina", nightlyUsd: 105, styles: ["food", "wine", "mountains"], highlights: ["vineyards", "Andes", "Uco Valley"] },
]);
