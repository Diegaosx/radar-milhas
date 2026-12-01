import type { CabinClass, ProgramCode } from "@prisma/client";

export interface DealMessageInput {
  cabin: CabinClass;
  originCity: string;
  originIata: string;
  destinationCity: string;
  destinationIata: string;
  destinationCountryFlag: string;
  airline: string;
  program: ProgramCode;
  outboundMiles: number;
  inboundMiles: number;
  outboundDatesText: string;
  inboundDatesText: string;
  milheiroBrl: number;
  emitLinkUrl: string;
  supportNote: string;
}

const PROGRAM_DISPLAY: Record<ProgramCode, string> = {
  SMILES: "Smiles",
  TUDOAZUL: "TudoAzul",
  LATAM_PASS: "LATAM Pass",
  ECONOMILHA: "EconoMilha",
};

export function formatMilesPtBr(miles: number): string {
  return Math.round(miles).toLocaleString("pt-BR");
}

export function formatBrlCurrency(amount: number): string {
  return amount.toLocaleString("pt-BR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function computeLegBrl(miles: number, milheiroBrl: number): number {
  return Number(((miles / 1000) * milheiroBrl).toFixed(2));
}

export function formatDealMessage(input: DealMessageInput): string {
  const programLabel = PROGRAM_DISPLAY[input.program];
  const outboundBrl = computeLegBrl(input.outboundMiles, input.milheiroBrl);
  const inboundBrl = computeLegBrl(input.inboundMiles, input.milheiroBrl);
  const totalBrl = Number((outboundBrl + inboundBrl).toFixed(2));
  const flagPart = input.destinationCountryFlag ? ` ${input.destinationCountryFlag}` : "";

  return [
    `🌟 Classe de Viagem : ${input.cabin}`,
    ``,
    `🗺️ Origem : ${input.originCity} (${input.originIata}) ✈️ Destino : ${input.destinationCity} (${input.destinationIata})${flagPart}`,
    ``,
    `🏢 Companhia Aérea : ${input.airline}`,
    `🪙 Tipo de milhas : ${programLabel}`,
    `🔁 Tipo de viagem : Ida e Volta`,
    `💵 Valor por trecho : ${formatMilesPtBr(input.outboundMiles)} / ${formatMilesPtBr(input.inboundMiles)} Milhas ${programLabel} + taxas`,
    ``,
    `📅 Datas de ida :`,
    input.outboundDatesText,
    ``,
    `📅 Datas de volta :`,
    input.inboundDatesText,
    ``,
    `🤑 Média em dinheiro em nosso sistema de compra de milhas (${input.supportNote}):`,
    `Ida: ${formatMilesPtBr(input.outboundMiles)} x R$ ${formatBrlCurrency(input.milheiroBrl)} = R$ ${formatBrlCurrency(outboundBrl)} + txs`,
    `Volta: ${formatMilesPtBr(input.inboundMiles)} x R$ ${formatBrlCurrency(input.milheiroBrl)} = R$ ${formatBrlCurrency(inboundBrl)} + txs`,
    `💲 Total Ida e Volta: R$ ${formatBrlCurrency(totalBrl)} + txs`,
    ``,
    `⭐ Quer emitir HOJE com praticidade e agilidade?`,
    `👇 Preencha seu pedido aqui:`,
    `📲 ${input.emitLinkUrl}`,
  ].join("\n");
}
