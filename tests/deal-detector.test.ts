import { describe, expect, it } from "vitest";
import { extractFaresFromJsonPayload } from "../src/adapters/parse-utils.js";
import { evaluateRouteOpportunity } from "../src/services/deal-detector.js";

describe("deal-detector and payload normalization", () => {
  it("detects below-average deals and builds compressed outbound/inbound ranges", () => {
    const oldDate = new Date("2026-11-10T10:00:00Z");
    const recentDate = new Date("2026-12-01T10:00:00Z");

    const deal = evaluateRouteOpportunity({
      routeId: "route-ssa",
      originIata: "GRU",
      originCity: "São Paulo",
      destinationIata: "SSA",
      destinationCity: "Salvador",
      destinationCountryFlag: "🇧🇷",
      cabin: "ECONOMICA",
      program: "SMILES",
      defaultAirline: "GOL",
      milheiroBrl: 18.0,
      maxTargetOutboundMiles: 25000,
      maxTargetInboundMiles: 25000,
      minDiscountPct: 20,
      snapshots: [
        // Historical baseline (higher fares)
        { direction: "OUTBOUND", travelDate: "2027-03-10", miles: 48000, airline: "GOL", scrapedAt: oldDate },
        { direction: "OUTBOUND", travelDate: "2027-03-11", miles: 49000, airline: "GOL", scrapedAt: oldDate },
        { direction: "INBOUND", travelDate: "2027-03-18", miles: 47000, airline: "GOL", scrapedAt: oldDate },
        // Current promo drop across multiple days
        { direction: "OUTBOUND", travelDate: "2027-03-10", miles: 21000, airline: "GOL", scrapedAt: recentDate },
        { direction: "OUTBOUND", travelDate: "2027-03-11", miles: 21000, airline: "GOL", scrapedAt: recentDate },
        { direction: "OUTBOUND", travelDate: "2027-03-12", miles: 21000, airline: "GOL", scrapedAt: recentDate },
        { direction: "INBOUND", travelDate: "2027-03-18", miles: 22000, airline: "GOL", scrapedAt: recentDate },
        { direction: "INBOUND", travelDate: "2027-03-20", miles: 22000, airline: "GOL", scrapedAt: recentDate },
      ],
    });

    expect(deal).not.toBeNull();
    expect(deal?.outboundMiles).toBe(21000);
    expect(deal?.inboundMiles).toBe(22000);
    expect(deal?.outboundDatesText).toBe("Mar/27:10 a 12");
    expect(deal?.inboundDatesText).toBe("Mar/27:18,20");
    expect(deal?.totalBrl).toBe(774);
  });

  it("extracts normalized candidates from nested calendar JSON responses", () => {
    const sample = {
      calendar: [
        { date: "2027-03-01", lowestMiles: 19500, direction: "OUTBOUND", taxes: 55.2 },
        { date: "2027-03-08", lowestMiles: 20100, direction: "INBOUND", taxes: 55.2 },
      ],
    };

    const parsed = extractFaresFromJsonPayload(sample, {
      program: "LATAM_PASS",
      defaultAirline: "LATAM",
      cabin: "ECONOMICA",
      defaultDirection: "OUTBOUND",
      fallbackDate: "2027-03-01",
    });

    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({
      program: "LATAM_PASS",
      direction: "OUTBOUND",
      travelDate: "2027-03-01",
      miles: 19500,
    });
    expect(parsed[1]).toMatchObject({
      direction: "INBOUND",
      travelDate: "2027-03-08",
      miles: 20100,
    });
  });
});
