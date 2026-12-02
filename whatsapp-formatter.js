const PROGRAM_DISPLAY = {
    SMILES: "Smiles",
    TUDOAZUL: "TudoAzul",
    LATAM_PASS: "LATAM Pass",
    ECONOMILHA: "EconoMilha",
};
export function formatMilesPtBr(miles) {
    return Math.round(miles).toLocaleString("pt-BR");
}
export function formatBrlCurrency(amount) {
    return amount.toLocaleString("pt-BR", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    });
}
export function computeLegBrl(miles, milheiroBrl) {
    return Number(((miles / 1000) * milheiroBrl).toFixed(2));
}
export function formatDealMessage(input) {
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
//# sourceMappingURL=whatsapp-formatter.js.map