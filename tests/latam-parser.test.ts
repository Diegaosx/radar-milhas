import { describe, expect, it } from "vitest";
import {
  calibrateCalendarPromoCandidates,
  parseLatamCalendarDayLabel,
  parseLatamOfferCardText,
} from "../src/adapters/parse-utils.js";

describe("LATAM Pass offer card parser", () => {
  it("parses direct and multi-stop LATAM Pass DOM flight cards accurately", () => {
    const directCard = `
      Mais rápido
      11:00
      GRU
      Duração
      2 h 20 min.
      13:20
      SSA
      Por pessoa a partir de
      42.392 milhas
      + BRL 35,75
      Inclui taxas e impostos
      Direto
      Operado pela
      LATAM Airlines Brasil
    `;

    const inboundCard = `
      Mais econômico
      3:10
      SSA
      Duração
      2 h 30 min.
      5:40
      GRU
      Por pessoa a partir de
      51.102 milhas
      + BRL 55,62
      Inclui taxas e impostos
      Direto
      Operado pela
      LATAM Airlines Brasil
    `;

    const twoStopsCard = `
      Mais econômico
      23:35
      GRU
      16:45 +1 SSA
      Por pessoa a partir de
      31.351 milhas
      + BRL 35,75
      2 paradas
      Operado pela
      LATAM Airlines Brasil
    `;

    expect(
      parseLatamOfferCardText(directCard, {
        cabin: "ECONOMICA",
        direction: "OUTBOUND",
        travelDate: "2026-12-30",
      }),
    ).toMatchObject({
      program: "LATAM_PASS",
      airline: "LATAM",
      miles: 42392,
      taxesBrl: 35.75,
      stops: 0,
      direction: "OUTBOUND",
    });

    expect(
      parseLatamOfferCardText(inboundCard, {
        cabin: "ECONOMICA",
        direction: "INBOUND",
        travelDate: "2027-01-05",
      }),
    ).toMatchObject({
      miles: 51102,
      taxesBrl: 55.62,
      stops: 0,
      direction: "INBOUND",
    });

    expect(
      parseLatamOfferCardText(twoStopsCard, {
        cabin: "ECONOMICA",
        direction: "OUTBOUND",
        travelDate: "2026-12-30",
      }),
    ).toMatchObject({
      miles: 31351,
      taxesBrl: 35.75,
      stops: 2,
    });
  });

  it("parses LATAM calendar aria-labels and expands promo dates across months", () => {
    expect(
      parseLatamCalendarDayLabel("quinta-feira, 7 de janeiro de 2027.  1.194,39 BRL."),
    ).toEqual({ travelDate: "2027-01-07", priceBrl: 1194.39 });

    expect(
      parseLatamCalendarDayLabel("segunda-feira, 1 de março de 2027. 1.199,41 BRL."),
    ).toEqual({ travelDate: "2027-03-01", priceBrl: 1199.41 });

    const expanded = calibrateCalendarPromoCandidates({
      reference: {
        program: "LATAM_PASS",
        airline: "LATAM Airlines Brasil",
        cabin: "ECONOMICA",
        direction: "OUTBOUND",
        travelDate: "2027-01-17",
        miles: 37386,
        taxesBrl: 122.7,
        stops: 1,
        sourceMode: "OFFICIAL_DOM",
      },
      todayIso: "2026-12-01",
      calendarDays: [
        { travelDate: "2027-01-17", priceBrl: 1194.39 },
        { travelDate: "2027-01-18", priceBrl: 1194.39 },
        { travelDate: "2027-02-05", priceBrl: 2299.04 },
        { travelDate: "2027-02-14", priceBrl: 1194.39 },
        { travelDate: "2027-03-01", priceBrl: 1199.41 },
      ],
    });

    expect(expanded.map((c) => c.travelDate)).toEqual([
      "2027-01-17",
      "2027-01-18",
      "2027-02-14",
      "2027-03-01",
    ]);
    expect(expanded[3]?.miles).toBe(37386);
    expect(expanded[3]?.sourceMode).toBe("CALENDAR_TIER");
  });
});
