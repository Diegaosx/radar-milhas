import { describe, expect, it } from "vitest";
import { STARTER_ROUTES } from "../src/seed/regional-routes.js";

const BRAZIL_27_CAPITAL_DESTINATIONS = [
  "RBR", // Rio Branco
  "MCZ", // Maceio
  "MCP", // Macapa
  "MAO", // Manaus
  "SSA", // Salvador
  "FOR", // Fortaleza
  "BSB", // Brasilia
  "VIX", // Vitoria
  "GYN", // Goiania
  "SLZ", // Sao Luis
  "CGB", // Cuiaba
  "CGR", // Campo Grande
  "CNF", // Belo Horizonte
  "BEL", // Belem
  "JPA", // Joao Pessoa
  "CWB", // Curitiba
  "REC", // Recife
  "THE", // Teresina
  "GIG", // Rio de Janeiro
  "NAT", // Natal
  "POA", // Porto Alegre
  "PVH", // Porto Velho
  "BVB", // Boa Vista
  "FLN", // Florianopolis
  "GRU", // Sao Paulo
  "AJU", // Aracaju
  "PMW", // Palmas
];

const SP_INTERIOR_DESTINATIONS = ["RAO", "SJP", "PPB", "JTC", "ARU", "MII"];

describe("regional-routes seed coverage", () => {
  it("contains no duplicate origin-destination-cabin keys", () => {
    const seen = new Set<string>();
    for (const r of STARTER_ROUTES) {
      const key = `${r.originIata}->${r.destinationIata}:${r.cabin}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
  });

  it("covers all 27 Brazilian capitals and main Sao Paulo state hubs", () => {
    const destinations = new Set(STARTER_ROUTES.map((r) => r.destinationIata));
    for (const cap of BRAZIL_27_CAPITAL_DESTINATIONS) {
      expect(destinations.has(cap)).toBe(true);
    }
    for (const spCity of SP_INTERIOR_DESTINATIONS) {
      expect(destinations.has(spCity)).toBe(true);
    }
  });
});
