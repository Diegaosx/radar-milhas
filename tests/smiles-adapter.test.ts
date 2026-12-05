import type { Page } from "playwright";
import { describe, expect, it } from "vitest";
import { SmilesAdapter } from "../src/adapters/program-adapters.js";
import type { ScanRequest } from "../src/types/domain.js";

class TestableSmilesAdapter extends SmilesAdapter {
  extract(req: ScanRequest, page: Page) {
    return this.extractFromDom(req, page);
  }
}

const sampleReq: ScanRequest = {
  originIata: "GRU",
  destinationIata: "SSA",
  outboundDate: "2026-12-20",
  inboundDate: "2026-12-27",
  cabin: "ECONOMY",
};

describe("SmilesAdapter DOM extraction", () => {
  it("retries once when execution context is destroyed by navigation", async () => {
    let calls = 0;
    const fakePage = {
      waitForLoadState: async () => undefined,
      waitForTimeout: async () => undefined,
      locator: () => ({
        allInnerTexts: async () => {
          calls += 1;
          if (calls === 1) {
            throw new Error(
              "locator.allInnerTexts: Execution context was destroyed, most likely because of a navigation",
            );
          }
          return ["Voo GOL direto 18.400 milhas + R$ 45,90"];
        },
      }),
    } as unknown as Page;

    const adapter = new TestableSmilesAdapter();
    const candidates = await adapter.extract(sampleReq, fakePage);

    expect(calls).toBe(2);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.miles).toBe(18400);
    expect(candidates[0]?.taxesBrl).toBeCloseTo(45.9);
  });

  it("returns empty list when context remains unavailable", async () => {
    const fakePage = {
      waitForLoadState: async () => undefined,
      waitForTimeout: async () => undefined,
      locator: () => ({
        allInnerTexts: async () => {
          throw new Error("Execution context was destroyed");
        },
      }),
    } as unknown as Page;

    const adapter = new TestableSmilesAdapter();
    const candidates = await adapter.extract(sampleReq, fakePage);

    expect(candidates).toEqual([]);
  });
});
