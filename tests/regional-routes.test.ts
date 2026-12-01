import { describe, expect, it } from "vitest";
import { STARTER_ROUTES } from "../src/seed/regional-routes.js";

const BRAZIL_27_CAPITAL_DESTINATIONS = [
  "RBR", "MCZ", "MCP", "MAO", "SSA", "FOR", "BSB", "VIX", "GYN",
  "SLZ", "CGB", "CGR", "CNF", "BEL", "JPA", "CWB", "REC", "THE",
  "GIG", "NAT", "POA", "PVH", "BVB", "FLN", "GRU", "AJU", "PMW",
];

const SP_INTERIOR_DESTINATIONS = ["RAO", "SJP", "PPB", "JTC", "ARU", "MII"];

describe("regional-routes seed coverage", () => {
  it("contains no duplicate or same-city origin-destination keys", () => {
    const seen = new Set<string>();
    for (const r of STARTER_ROUTES) {
      const key = `${r.originIata}->${r.destinationIata}:${r.cabin}`;
      expect(seen.has(key)).toBe(false);
      expect(r.originIata).not.toBe(r.destinationIata);
      seen.add(key);
    }
  });

  it("covers multi-hub supplier-grade network across all 27 Brazilian capitals and SP interior", () => {
    expect(STARTER_ROUTES.length).toBeGreaterThanOrEqual(200);

    const origins = new Set(STARTER_ROUTES.map((r) => r.originIata));
    for (const hub of ["GRU", "CGH", "VCP", "GIG", "SDU", "CNF", "BSB", "CWB", "POA", "SSA", "REC", "FOR", "MAO", "BEL"]) {
      expect(origins.has(hub)).toBe(true);
    }

    const destinations = new Set(STARTER_ROUTES.map((r) => r.destinationIata));
    for (const cap of BRAZIL_27_CAPITAL_DESTINATIONS) {
      expect(destinations.has(cap)).toBe(true);
    }
    for (const spCity of SP_INTERIOR_DESTINATIONS) {
      expect(destinations.has(spCity)).toBe(true);
    }
  });
});
