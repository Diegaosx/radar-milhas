const PT_MONTHS = {
  jan: 1,
  fev: 2,
  mar: 3,
  abr: 4,
  mai: 5,
  jun: 6,
  jul: 7,
  ago: 8,
  set: 9,
  out: 10,
  nov: 11,
  dez: 12,
};

const BLOCKED_MARKERS = [
  "validacao de seguranca",
  "validação de segurança",
  "access denied",
  "ops! só um momento",
  "ops! so um momento",
  "pardon our interruption",
  "verify you are human",
  "eu sou humano",
  "auth.latamairlines.com",
  "sso.smiles",
  "/login",
];

const EMPTY_MARKERS = [
  "não encontramos nenhum resultado",
  "nao encontramos nenhum resultado",
  "não encontramos voos",
  "nao encontramos voos",
  "nenhum voo encontrado",
  "sem voos disponíveis",
  "sem voos disponiveis",
];

function pad2(value) {
  return String(value).padStart(2, "0");
}

function formatUtcDate(date) {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

export function buildSampleDates(now = new Date(), outboundOffsetDays = 14, stayDays = 7) {
  const baseMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 12, 0, 0);
  const outDate = new Date(baseMs + outboundOffsetDays * 86400000);
  const inDate = new Date(baseMs + (outboundOffsetDays + stayDays) * 86400000);
  return {
    outboundDate: formatUtcDate(outDate),
    inboundDate: formatUtcDate(inDate),
  };
}

export function toNoonUtcEpochMs(dateIso) {
  const [year, month, day] = String(dateIso).split("-").map(Number);
  return Date.UTC(year, month - 1, day, 12, 0, 0);
}

export function toUsSlashDate(dateIso) {
  const [year, month, day] = String(dateIso).split("-");
  return `${month}/${day}/${year}`;
}

export function toBrDayMonth(dateIso) {
  const [, month, day] = String(dateIso).split("-");
  return `${day}/${month}`;
}

export function parseBrazilianInteger(raw) {
  if (!raw) return null;
  const digits = String(raw).replace(/[^\d]/g, "");
  if (!digits) return null;
  const value = Number.parseInt(digits, 10);
  return Number.isFinite(value) ? value : null;
}

export function parseBrazilianCurrency(raw) {
  if (!raw) return null;
  const cleaned = String(raw).trim().replace(/\./g, "").replace(",", ".");
  const value = Number.parseFloat(cleaned);
  return Number.isFinite(value) && value >= 0 ? Number(value.toFixed(2)) : null;
}

export function inferIsoDateFromDayMonth(dayStr, monthPt, fallbackIso) {
  const monthNum = PT_MONTHS[String(monthPt || "").toLowerCase().slice(0, 3)];
  const dayNum = Number.parseInt(dayStr, 10);
  if (!monthNum || !dayNum || !fallbackIso) return fallbackIso;

  const [fbYear, fbMonth] = String(fallbackIso).split("-").map(Number);
  let year = fbYear;
  if (monthNum < fbMonth - 6) year += 1;
  if (monthNum > fbMonth + 6) year -= 1;
  return `${year}-${pad2(monthNum)}-${pad2(dayNum)}`;
}

export function buildProgramJobs(program, route, dates) {
  const origin = route.originIata;
  const destination = route.destinationIata;
  const cabin = route.cabin === "EXECUTIVA" ? "EXECUTIVA" : "ECONOMICA";

  if (program === "SMILES") {
    const cabinCode = cabin === "EXECUTIVA" ? "EXECUTIVE" : "ECONOMIC";
    const mkUrl = (orig, dest, dateIso) =>
      `https://www.smiles.com.br/mfe/emissao-passagem/?adults=1&cabin=${cabinCode}&children=0&departureDate=${toNoonUtcEpochMs(dateIso)}&infants=0&isElegible=false&isFlexibleDateChecked=false&searchType=g3&segments=1&tripType=2&originAirport=${orig}&originAirportIsAny=false&destinationAirport=${dest}&destinAirportIsAny=false`;

    return [
      { direction: "OUTBOUND", url: mkUrl(origin, destination, dates.outboundDate), defaultTravelDate: dates.outboundDate },
      { direction: "INBOUND", url: mkUrl(destination, origin, dates.inboundDate), defaultTravelDate: dates.inboundDate },
    ];
  }

  if (program === "LATAM_PASS") {
    const latamCabin = cabin === "EXECUTIVA" ? "Business" : "Economy";
    const mkUrl = (orig, dest, dateIso) =>
      `https://www.latamairlines.com/br/pt/oferta-voos?origin=${orig}&destination=${dest}&outbound=${dateIso}T15:00:00.000Z&inbound=null&adt=1&chd=0&inf=0&trip=OW&cabin=${latamCabin}&redemption=true&sort=RECOMMENDED`;

    return [
      { direction: "OUTBOUND", url: mkUrl(origin, destination, dates.outboundDate), defaultTravelDate: dates.outboundDate },
      { direction: "INBOUND", url: mkUrl(destination, origin, dates.inboundDate), defaultTravelDate: dates.inboundDate },
    ];
  }

  if (program === "TUDOAZUL") {
    const outUs = toUsSlashDate(dates.outboundDate);
    const inUs = toUsSlashDate(dates.inboundDate);
    const url = `https://www.voeazul.com.br/br/pt/home/selecao-voo?c[0].ds=${origin}&c[0].as=${destination}&c[0].std=${outUs}&c[1].ds=${destination}&c[1].as=${origin}&c[1].std=${inUs}&p[0].t=ADT&p[0].c=1&cc=PTS`;
    return [
      { direction: "ROUNDTRIP", url, defaultTravelDate: dates.outboundDate },
    ];
  }

  return [];
}

export function detectPageState(program, text, title = "", url = "") {
  const combined = `${title}\n${url}\n${text}`.toLowerCase();

  for (const marker of BLOCKED_MARKERS) {
    if (combined.includes(marker)) {
      return { status: "BLOCKED", reason: marker };
    }
  }

  if (program === "TUDOAZUL" && combined.includes("estamos esquentando os motores")) {
    return { status: "LOADING", reason: "tudoazul-loading" };
  }

  const hasMilesText = /[\d.]{4,}\s*(?:milhas|pontos)/i.test(text || "");
  if (hasMilesText) {
    return { status: "READY", reason: null };
  }

  for (const marker of EMPTY_MARKERS) {
    if (combined.includes(marker)) {
      return { status: "EMPTY", reason: marker };
    }
  }

  return { status: "LOADING", reason: "awaiting-fares" };
}

function extractStops(snippet) {
  if (/direto/i.test(snippet)) return 0;
  const match = snippet.match(/(\d+)\s*(?:parada|conex[õo]es|conex[ãa]o|escala)/i);
  return match ? Number.parseInt(match[1], 10) : null;
}

function extractFlightCode(snippet, prefixPattern) {
  const match = snippet.match(prefixPattern);
  return match ? match[0].replace(/\s+/g, " ").trim().toUpperCase() : null;
}

function dedupeAndSortCandidates(candidates, maxPerDirection = 20) {
  const seen = new Set();
  const byDir = new Map();

  for (const item of candidates) {
    if (!item || !Number.isFinite(item.miles) || item.miles < 1000) continue;
    const dir = item.direction || "OUTBOUND";
    const key = `${dir}|${item.travelDate || ""}|${item.miles}|${item.flightCode || ""}`;
    if (seen.has(key)) continue;
    seen.add(key);

    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir).push(item);
  }

  const result = [];
  for (const items of byDir.values()) {
    items.sort((a, b) => a.miles - b.miles);
    result.push(...items.slice(0, maxPerDirection));
  }
  return result;
}

function parseSmilesText(text, direction, defaultTravelDate) {
  const out = [];
  const calendarRegex = /(?:Seg|Ter|Qua|Qui|Sex|S[áa]b|Dom),\s*(\d{1,2})\s*(jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)[\s\S]{0,60}?([\d.]{4,})\s*milhas/gi;
  let calMatch;
  while ((calMatch = calendarRegex.exec(text)) !== null) {
    const miles = parseBrazilianInteger(calMatch[3]);
    if (miles && miles >= 1000) {
      out.push({
        miles,
        taxesBrl: null,
        direction,
        travelDate: inferIsoDateFromDayMonth(calMatch[1], calMatch[2], defaultTravelDate),
        stops: null,
        flightCode: null,
        airline: "GOL",
        sourceMode: "CHROME_EXTENSION",
      });
    }
  }

  const cardRegex = /([\d.]{4,})\s*milhas/gi;
  let cardMatch;
  let prevEnd = 0;
  while ((cardMatch = cardRegex.exec(text)) !== null) {
    const idx = cardMatch.index;
    const prefix = text.slice(Math.max(prevEnd, idx - 220), idx);
    const suffix = text.slice(idx, Math.min(text.length, idx + 120));
    prevEnd = idx + cardMatch[0].length;
    const windowText = `${prefix}\n${suffix}`;

    if (/(?:Seg|Ter|Qua|Qui|Sex|S[áa]b|Dom),\s*\d{1,2}\s*(?:jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)\s*$/i.test(prefix.trim())) {
      continue;
    }

    const miles = parseBrazilianInteger(cardMatch[1]);
    if (!miles || miles < 1000) continue;

    const taxMatch = suffix.match(/R\$\s*([\d.,]+)/i) || windowText.match(/taxa[^0-9]{0,20}R\$\s*([\d.,]+)/i);
    out.push({
      miles,
      taxesBrl: taxMatch ? parseBrazilianCurrency(taxMatch[1]) : null,
      direction,
      travelDate: defaultTravelDate,
      stops: extractStops(windowText),
      flightCode: extractFlightCode(windowText, /G3[-\s]*\d{3,4}/i),
      airline: "GOL",
      sourceMode: "CHROME_EXTENSION",
    });
  }

  return dedupeAndSortCandidates(out);
}

function parseLatamText(text, direction, defaultTravelDate) {
  const out = [];
  const priceRegex = /([\d.]{4,})\s*milhas(?:\s*\+\s*(?:BRL|R\$)\s*([\d.,]+))?/gi;
  let match;
  let prevEnd = 0;
  while ((match = priceRegex.exec(text)) !== null) {
    const miles = parseBrazilianInteger(match[1]);
    const idx = match.index;
    const windowStart = Math.max(prevEnd, idx - 260);
    prevEnd = idx + match[0].length;
    if (!miles || miles < 1000) continue;

    const windowText = text.slice(windowStart, Math.min(text.length, idx + match[0].length + 40));
    out.push({
      miles,
      taxesBrl: match[2] ? parseBrazilianCurrency(match[2]) : null,
      direction,
      travelDate: defaultTravelDate,
      stops: extractStops(windowText),
      flightCode: extractFlightCode(windowText, /LA[-\s]*\d{3,4}/i),
      airline: "LATAM",
      sourceMode: "CHROME_EXTENSION",
    });
  }
  return dedupeAndSortCandidates(out);
}

function splitTudoAzulSections(text, outboundDate, inboundDate) {
  const inDayMonth = toBrDayMonth(inboundDate);
  const outDayMonth = toBrDayMonth(outboundDate);

  const inboundHeaderRegex = new RegExp(
    `(?:SEG|TER|QUA|QUI|SEX|S[ÁA]B|SAB|DOM)\\s+${inDayMonth.replace("/", "\\/")}`,
    "i",
  );
  const inboundMatch = inboundHeaderRegex.exec(text);
  if (inboundMatch) {
    const outboundHeaderRegex = new RegExp(
      `(?:SEG|TER|QUA|QUI|SEX|S[ÁA]B|SAB|DOM)\\s+${outDayMonth.replace("/", "\\/")}`,
      "i",
    );
    const outMatch = outboundHeaderRegex.exec(text);
    const outStart = outMatch ? outMatch.index : 0;
    const inStart = inboundMatch.index;

    if (inStart > outStart) {
      return [
        { direction: "OUTBOUND", travelDate: outboundDate, chunk: text.slice(outStart, inStart) },
        { direction: "INBOUND", travelDate: inboundDate, chunk: text.slice(inStart) },
      ];
    }
  }

  return [{ direction: "OUTBOUND", travelDate: outboundDate, chunk: text }];
}

function parseTudoAzulText(text, outboundDate, inboundDate) {
  const sections = splitTudoAzulSections(text, outboundDate, inboundDate);
  const out = [];

  for (const section of sections) {
    const pointsRegex = /([\d.]{4,})\s*pontos/gi;
    let match;
    let prevEnd = 0;
    while ((match = pointsRegex.exec(section.chunk)) !== null) {
      const miles = parseBrazilianInteger(match[1]);
      const idx = match.index;
      const beforeStart = Math.max(prevEnd, idx - 260);
      prevEnd = idx + match[0].length;
      if (!miles || miles < 2000) continue;

      const before = section.chunk.slice(beforeStart, idx);
      const after = section.chunk.slice(idx, Math.min(section.chunk.length, idx + 80));
      const windowText = `${before}\n${after}`;
      const vooMatch = before.match(/Voo\s*(\d{3,5})/i);

      out.push({
        miles,
        taxesBrl: null,
        direction: section.direction,
        travelDate: section.travelDate,
        stops: extractStops(windowText),
        flightCode: vooMatch ? `AD ${vooMatch[1]}` : null,
        airline: "Azul",
        sourceMode: "CHROME_EXTENSION",
      });
    }
  }

  return dedupeAndSortCandidates(out);
}

export function parseMilesCandidates(program, text, options = {}) {
  if (!text) return [];
  if (program === "SMILES") {
    return parseSmilesText(text, options.direction || "OUTBOUND", options.defaultTravelDate);
  }
  if (program === "LATAM_PASS") {
    return parseLatamText(text, options.direction || "OUTBOUND", options.defaultTravelDate);
  }
  if (program === "TUDOAZUL") {
    return parseTudoAzulText(text, options.outboundDate, options.inboundDate);
  }
  return [];
}

export function prioritizeRoutes(routes) {
  return [...(routes || [])]
    .filter((route) => route && route.active !== false)
    .sort((a, b) => {
      const aTime = a.lastScannedAt ? Date.parse(a.lastScannedAt) : 0;
      const bTime = b.lastScannedAt ? Date.parse(b.lastScannedAt) : 0;
      if (aTime !== bTime) return aTime - bTime;
      return (a.priority ?? 10) - (b.priority ?? 10);
    });
}

export function selectNextJob(routes, cursorIndex = 0, programs = ["SMILES", "TUDOAZUL", "LATAM_PASS"]) {
  const orderedRoutes = prioritizeRoutes(routes);
  const enabledPrograms = programs.length > 0 ? programs : ["SMILES", "TUDOAZUL", "LATAM_PASS"];
  if (orderedRoutes.length === 0) return null;

  const totalSlots = orderedRoutes.length * enabledPrograms.length;
  const normalizedCursor = ((cursorIndex % totalSlots) + totalSlots) % totalSlots;
  const routeIdx = Math.floor(normalizedCursor / enabledPrograms.length);
  const programIdx = normalizedCursor % enabledPrograms.length;

  return {
    route: orderedRoutes[routeIdx],
    program: enabledPrograms[programIdx],
    nextCursor: (normalizedCursor + 1) % totalSlots,
  };
}
