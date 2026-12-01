import type { CabinClass, LegDirection, ProgramCode } from "@prisma/client";
import {
  formatPortugueseFullDate,
  toNoonUtcEpochMs,
} from "../services/date-ranges.js";
import type { FareCandidate, ScanRequest } from "../types/domain.js";

export function parsePtBrInteger(raw: string): number | null {
  const digits = raw.replace(/\./g, "").replace(/[^\d]/g, "");
  if (!digits) return null;
  const val = Number.parseInt(digits, 10);
  return Number.isFinite(val) ? val : null;
}

export function parsePtBrDecimal(raw: string): number | null {
  const cleaned = raw
    .replace(/R\$/gi, "")
    .replace(/\s+/g, "")
    .replace(/\./g, "")
    .replace(",", ".");
  const match = /-?\d+(\.\d+)?/.exec(cleaned);
  if (!match) return null;
  const val = Number.parseFloat(match[0]);
  return Number.isFinite(val) ? val : null;
}

export function parseLatamOfferCardText(
  text: string,
  meta: { cabin: CabinClass; direction: LegDirection; travelDate: string },
): FareCandidate | null {
  const milesMatch = /([\d.]+)\s*milhas/i.exec(text);
  if (!milesMatch) return null;
  const miles = parsePtBrInteger(milesMatch[1]);
  if (!miles || miles < 100) return null;

  const brlMatch = /\+\s*BRL\s*([\d.,]+)/i.exec(text);
  const rsMatch = /R\$\s*([\d.,]+)/i.exec(text);
  const taxesBrl = brlMatch
    ? parsePtBrDecimal(brlMatch[1])
    : rsMatch
      ? parsePtBrDecimal(rsMatch[1])
      : null;

  const stopsMatch = /(\d+)\s*parada/i.exec(text);
  const stops = /\bDireto\b/i.test(text)
    ? 0
    : stopsMatch
      ? Number.parseInt(stopsMatch[1], 10)
      : null;

  const operatorMatch = /Operado pela\s+([^\n]+)/i.exec(text);
  const airline = operatorMatch?.[1]?.trim() || "LATAM";

  return {
    program: "LATAM_PASS",
    airline: airline.includes("LATAM") ? "LATAM" : airline,
    cabin: meta.cabin,
    direction: meta.direction,
    travelDate: meta.travelDate,
    miles,
    taxesBrl,
    stops,
    sourceMode: "OFFICIAL_DOM_OW",
  };
}

export function buildScanTemplateVars(req: ScanRequest): Record<string, string | number> {
  return {
    origin: req.originIata,
    originCity: req.originCity,
    destination: req.destinationIata,
    destinationCity: req.destinationCity,
    outboundDate: req.outboundDate,
    inboundDate: req.inboundDate,
    outboundPortugueseDate: formatPortugueseFullDate(req.outboundDate),
    inboundPortugueseDate: formatPortugueseFullDate(req.inboundDate),
    outboundEpochMsNoonUtc: toNoonUtcEpochMs(req.outboundDate),
    inboundEpochMsNoonUtc: toNoonUtcEpochMs(req.inboundDate),
    adults: req.adults ?? 1,
    children: req.children ?? 0,
    infants: req.infants ?? 0,
    tripType: 2,
    cabinCode: req.cabin === "EXECUTIVA" ? "BUSINESS" : "ECONOMIC",
    latamCabin: req.cabin === "EXECUTIVA" ? "Business" : "Economy",
  };
}

interface JsonWalkOptions {
  program: ProgramCode;
  defaultAirline: string;
  cabin: CabinClass;
  defaultDirection: LegDirection;
  fallbackDate: string;
}

/**
 * Normalizes flexible airline JSON calendar / flight payloads into FareCandidate records.
 * Handles common field variations across Smiles, LATAM BFF, Azul availability, and EconoMilha.
 */
export function extractFaresFromJsonPayload(
  payload: unknown,
  opts: JsonWalkOptions,
): FareCandidate[] {
  const candidates: FareCandidate[] = [];
  const seenKeys = new Set<string>();

  const visit = (node: unknown, depth: number) => {
    if (!node || depth > 8) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    if (typeof node !== "object") return;

    const obj = node as Record<string, unknown>;
    const milesRaw =
      obj.miles ??
      obj.points ??
      obj.lowestMiles ??
      obj.amountMiles ??
      obj.totalMiles ??
      obj.bestMiles;
    const dateRaw =
      obj.date ??
      obj.departureDate ??
      obj.travelDate ??
      obj.flightDate ??
      obj.day;

    if (typeof milesRaw === "number" && milesRaw > 100) {
      const normalizedDate = normalizeIsoDateMaybe(dateRaw) ?? opts.fallbackDate;
      const directionRaw = String(obj.direction ?? obj.leg ?? "").toUpperCase();
      const direction: LegDirection =
        directionRaw.includes("INBOUND") || directionRaw.includes("VOLTA") || directionRaw.includes("RETURN")
          ? "INBOUND"
          : opts.defaultDirection;

      const taxesRaw = obj.taxes ?? obj.taxesBrl ?? obj.taxAmount;
      const taxesBrl = typeof taxesRaw === "number" ? taxesRaw : null;
      const stops = typeof obj.stops === "number" ? obj.stops : null;
      const seatsAvailable =
        typeof obj.seatsAvailable === "number"
          ? obj.seatsAvailable
          : typeof obj.availableSeats === "number"
            ? obj.availableSeats
            : null;
      const airline =
        typeof obj.airline === "string" && obj.airline.trim()
          ? obj.airline.trim()
          : opts.defaultAirline;
      const flightCode =
        typeof obj.flightCode === "string"
          ? obj.flightCode
          : typeof obj.flightNumber === "string"
            ? obj.flightNumber
            : null;

      const dedupKey = `${direction}:${normalizedDate}:${Math.round(milesRaw)}:${airline}`;
      if (!seenKeys.has(dedupKey)) {
        seenKeys.add(dedupKey);
        candidates.push({
          program: opts.program,
          airline,
          cabin: opts.cabin,
          direction,
          travelDate: normalizedDate,
          miles: Math.round(milesRaw),
          taxesBrl,
          stops,
          seatsAvailable,
          flightCode,
          sourceMode: "OFFICIAL_NETWORK_JSON",
          rawPayload: obj,
        });
      }
    }

    for (const val of Object.values(obj)) {
      if (val && typeof val === "object") {
        visit(val, depth + 1);
      }
    }
  };

  visit(payload, 0);
  return candidates;
}

function normalizeIsoDateMaybe(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const isoMatch = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim());
  return isoMatch ? isoMatch[1] : null;
}
