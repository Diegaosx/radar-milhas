import { describe, expect, it } from "vitest";
import { formatDealMessage } from "../src/services/whatsapp-formatter.js";

describe("whatsapp-formatter", () => {
  it("formats LATAM Pass Orlando message matching client reference", () => {
    const msg = formatDealMessage({
      cabin: "ECONOMICA",
      originCity: "Sao Paulo",
      originIata: "GRU",
      destinationCity: "Orlando",
      destinationIata: "MCO",
      destinationCountryFlag: "🇺🇸",
      airline: "LATAM",
      program: "LATAM_PASS",
      outboundMiles: 41400,
      inboundMiles: 41400,
      outboundDatesText: "Fev/27:15 a 28\nMar/27:01 a 18,21 a 31\nAbr/27:01,04 a 06",
      inboundDatesText: "Fev/27:26\nMar/27:01 a 06,08 a 12,14 a 18,21 a 25,30,31\nAbr/27:01,02,04,06 a 08,11 a 13",
      milheiroBrl: 29.5,
      emitLinkUrl: "emitir.centraldevoos.com",
      supportNote: "Consulte nosso suporte para saber",
    });

    expect(msg).toContain("💵 Valor por trecho : 41.400 / 41.400 Milhas LATAM Pass + taxas");
    expect(msg).toContain("Ida: 41.400 x R$ 29,50 = R$ 1.221,30 + txs");
    expect(msg).toContain("💲 Total Ida e Volta: R$ 2.442,60 + txs");
    expect(msg).toContain("📲 emitir.centraldevoos.com");
  });

  it("formats Smiles GOL Foz do Iguacu pricing with R$ 18,00 milheiro", () => {
    const msg = formatDealMessage({
      cabin: "ECONOMICA",
      originCity: "Rio de Janeiro",
      originIata: "GIG",
      destinationCity: "Foz do Iguaçu",
      destinationIata: "IGU",
      destinationCountryFlag: "🇧🇷",
      airline: "GOL",
      program: "SMILES",
      outboundMiles: 25000,
      inboundMiles: 22600,
      outboundDatesText: "Mar/27:17,18",
      inboundDatesText: "Mar/27:29,31\nAbr/27:01",
      milheiroBrl: 18.0,
      emitLinkUrl: "emitir.centraldevoos.com",
      supportNote: "Consulte nosso suporte para saber",
    });

    expect(msg).toContain("Ida: 25.000 x R$ 18,00 = R$ 450,00 + txs");
    expect(msg).toContain("Volta: 22.600 x R$ 18,00 = R$ 406,80 + txs");
    expect(msg).toContain("💲 Total Ida e Volta: R$ 856,80 + txs");
  });
});
