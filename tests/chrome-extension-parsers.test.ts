import { describe, expect, it } from "vitest";
// @ts-expect-error ESM plain JavaScript module consumed by Chrome MV3 extension
import {
  buildProgramJobs,
  buildSampleDates,
  detectPageState,
  parseMilesCandidates,
  selectNextJob,
} from "../chrome-extension/parsers.js";

describe("chrome extension parsers", () => {
  it("builds deterministic UTC sample dates and program URLs", () => {
    const dates = buildSampleDates(new Date("2026-12-03T18:00:00.000Z"), 21, 6);
    expect(dates).toEqual({
      outboundDate: "2026-12-24",
      inboundDate: "2026-12-30",
    });

    const route = { originIata: "GRU", destinationIata: "MAO", cabin: "ECONOMICA" };
    const smilesJobs = buildProgramJobs("SMILES", route, dates);
    expect(smilesJobs).toHaveLength(2);
    expect(smilesJobs[0].url).toContain("tripType=2");
    expect(smilesJobs[0].url).toContain("originAirport=GRU&originAirportIsAny=false&destinationAirport=MAO");
    expect(smilesJobs[1].url).toContain("originAirport=MAO&originAirportIsAny=false&destinationAirport=GRU");

    const latamJobs = buildProgramJobs("LATAM_PASS", route, dates);
    expect(latamJobs[0].url).toContain("origin=GRU&destination=MAO&outbound=2026-12-24T15:00:00.000Z");

    const azulJobs = buildProgramJobs("TUDOAZUL", route, dates);
    expect(azulJobs).toHaveLength(1);
    expect(azulJobs[0].url).toContain("c[0].ds=GRU&c[0].as=MAO&c[0].std=12/24/2026");
    expect(azulJobs[0].url).toContain("c[1].ds=MAO&c[1].as=GRU&c[1].std=12/30/2026");
  });

  it("detects loading, blocked, empty and ready page states", () => {
    expect(detectPageState("TUDOAZUL", "Estamos esquentando os motores...")).toEqual({
      status: "LOADING",
      reason: "tudoazul-loading",
    });
    expect(detectPageState("SMILES", "Validação de segurança - tente novamente").status).toBe("BLOCKED");
    expect(detectPageState("LATAM_PASS", "", "Login", "https://auth.latamairlines.com/u/login").status).toBe("BLOCKED");
    expect(detectPageState("SMILES", "Não encontramos nenhum resultado para esta busca").status).toBe("EMPTY");
    expect(detectPageState("SMILES", "Voo G3 1234 A partir de 22.200 milhas Direto").status).toBe("READY");
  });

  it("parses Smiles calendar and flight card miles", () => {
    const sampleText = `
      Seg, 21 dez 42.100 milhas
      Qui, 24 dez 22.200 milhas
      G3 1620 Direto
      A partir de 22.200 milhas + taxas R$ 58,90
    `;
    const candidates = parseMilesCandidates("SMILES", sampleText, {
      direction: "OUTBOUND",
      defaultTravelDate: "2026-12-24",
    });

    expect(candidates.length).toBeGreaterThanOrEqual(2);
    expect(candidates[0]).toMatchObject({
      miles: 22200,
      direction: "OUTBOUND",
      sourceMode: "CHROME_EXTENSION",
    });
    const withTax = candidates.find((item: { taxesBrl: number | null }) => item.taxesBrl === 58.9);
    expect(withTax).toBeTruthy();
    expect(withTax.flightCode).toBe("G3 1620");
    expect(withTax.stops).toBe(0);
  });

  it("parses LATAM Pass flight fares with taxes", () => {
    const sampleText = `
      LA 3410 Direto 08:00 GRU -> REC
      Por pessoa a partir de
      18.903 milhas
      + BRL 35,91
      LA 3412 1 parada
      Por pessoa a partir de
      27.400 milhas + BRL 42,10
    `;
    const candidates = parseMilesCandidates("LATAM_PASS", sampleText, {
      direction: "INBOUND",
      defaultTravelDate: "2026-12-30",
    });

    expect(candidates).toHaveLength(2);
    expect(candidates[0]).toMatchObject({
      miles: 18903,
      taxesBrl: 35.91,
      direction: "INBOUND",
      travelDate: "2026-12-30",
      stops: 0,
      flightCode: "LA 3410",
      sourceMode: "CHROME_EXTENSION",
    });
    expect(candidates[1]).toMatchObject({
      miles: 27400,
      taxesBrl: 42.1,
      stops: 1,
      flightCode: "LA 3412",
    });
  });

  it("splits TudoAzul outbound and inbound sections accurately", () => {
    const sampleText = `
      São Paulo - Manaus - QUI 24/12
      Voo 2269 Direto 16.000pontos
      1 conexão • Voo 4079 55.000pontos
      Manaus - São Paulo - QUA 30/12
      Voo 2270 Direto 19.500pontos
    `;
    const candidates = parseMilesCandidates("TUDOAZUL", sampleText, {
      outboundDate: "2026-12-24",
      inboundDate: "2026-12-30",
    });

    expect(candidates).toHaveLength(3);
    expect(candidates[0]).toMatchObject({
      direction: "OUTBOUND",
      travelDate: "2026-12-24",
      miles: 16000,
      stops: 0,
      flightCode: "AD 2269",
    });
    expect(candidates[1]).toMatchObject({
      direction: "OUTBOUND",
      miles: 55000,
      stops: 1,
      flightCode: "AD 4079",
    });
    expect(candidates[2]).toMatchObject({
      direction: "INBOUND",
      travelDate: "2026-12-30",
      miles: 19500,
      stops: 0,
      flightCode: "AD 2270",
    });
  });

  it("prioritizes unscanned routes first and rotates cleanly across programs", () => {
    const routes = [
      { originIata: "GRU", destinationIata: "REC", lastScannedAt: "2026-12-03T10:00:00Z", priority: 1, active: true },
      { originIata: "MAO", destinationIata: "BEL", lastScannedAt: null, priority: 2, active: true },
      { originIata: "GIG", destinationIata: "SSA", lastScannedAt: null, priority: 1, active: true },
    ];

    const first = selectNextJob(routes, 0, ["SMILES", "TUDOAZUL"]);
    expect(first.route.originIata).toBe("GIG");
    expect(first.program).toBe("SMILES");

    const second = selectNextJob(routes, first.nextCursor, ["SMILES", "TUDOAZUL"]);
    expect(second.route.originIata).toBe("GIG");
    expect(second.program).toBe("TUDOAZUL");

    const third = selectNextJob(routes, second.nextCursor, ["SMILES", "TUDOAZUL"]);
    expect(third.route.originIata).toBe("MAO");
    expect(third.program).toBe("SMILES");
  });
});
