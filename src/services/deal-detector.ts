import crypto from "node:crypto";
import type { CabinClass, LegDirection, ProgramCode } from "@prisma/client";
import { env } from "../config/env.js";
import { prisma } from "../db/prisma.js";
import { compressPromotionalDates } from "./date-ranges.js";
import { computeLegBrl, formatDealMessage } from "./whatsapp-formatter.js";

export interface SnapshotPoint {
  direction: LegDirection;
  travelDate: string; // YYYY-MM-DD
  miles: number;
  airline: string;
  scrapedAt: Date;
}

export interface RouteEvaluationInput {
  routeId: string;
  originIata: string;
  originCity: string;
  destinationIata: string;
  destinationCity: string;
  destinationCountryFlag: string;
  cabin: CabinClass;
  program: ProgramCode;
  defaultAirline: string;
  milheiroBrl: number;
  maxTargetOutboundMiles?: number | null;
  maxTargetInboundMiles?: number | null;
  minDiscountPct: number;
  snapshots: SnapshotPoint[];
  tolerancePct?: number; // e.g., 0.02 allows grouping dates within 2% of floor
  emitLinkUrl?: string;
  supportNote?: string;
}

export interface EvaluatedDeal {
  routeId: string;
  program: ProgramCode;
  airline: string;
  cabin: CabinClass;
  outboundMiles: number;
  inboundMiles: number;
  outboundDatesText: string;
  inboundDatesText: string;
  milheiroBrl: number;
  outboundBrl: number;
  inboundBrl: number;
  totalBrl: number;
  discountPctVsAvg: number | null;
  dedupHash: string;
  formattedMessage: string;
}

function summarizeLatestByDate(
  snapshots: SnapshotPoint[],
  direction: LegDirection,
): { latestByDate: Map<string, SnapshotPoint>; avgMiles: number | null } {
  const dirRows = snapshots.filter((s) => s.direction === direction);
  if (dirRows.length === 0) {
    return { latestByDate: new Map(), avgMiles: null };
  }

  let sum = 0;
  const latestByDate = new Map<string, SnapshotPoint>();
  for (const row of dirRows) {
    sum += row.miles;
    const prev = latestByDate.get(row.travelDate);
    if (!prev || row.scrapedAt > prev.scrapedAt || (row.scrapedAt.getTime() === prev.scrapedAt.getTime() && row.miles < prev.miles)) {
      latestByDate.set(row.travelDate, row);
    }
  }

  return {
    latestByDate,
    avgMiles: sum / dirRows.length,
  };
}

function pickPromoDates(
  latestByDate: Map<string, SnapshotPoint>,
  tolerancePct: number,
): { minMiles: number; dates: string[]; airline: string } | null {
  if (latestByDate.size === 0) return null;

  let minPoint: SnapshotPoint | null = null;
  for (const pt of latestByDate.values()) {
    if (!minPoint || pt.miles < minPoint.miles) {
      minPoint = pt;
    }
  }
  if (!minPoint) return null;

  const ceiling = Math.round(minPoint.miles * (1 + tolerancePct));
  const dates: string[] = [];
  for (const pt of latestByDate.values()) {
    if (pt.miles <= ceiling) {
      dates.push(pt.travelDate);
    }
  }

  return {
    minMiles: minPoint.miles,
    dates: dates.sort(),
    airline: minPoint.airline,
  };
}

export function evaluateRouteOpportunity(input: RouteEvaluationInput): EvaluatedDeal | null {
  const tolerancePct = input.tolerancePct ?? 0.01;
  const outboundSummary = summarizeLatestByDate(input.snapshots, "OUTBOUND");
  const inboundSummary = summarizeLatestByDate(input.snapshots, "INBOUND");

  const outPromo = pickPromoDates(outboundSummary.latestByDate, tolerancePct);
  const inPromo = pickPromoDates(inboundSummary.latestByDate, tolerancePct);
  if (!outPromo || !inPromo) return null;

  const avgCombined =
    outboundSummary.avgMiles && inboundSummary.avgMiles
      ? outboundSummary.avgMiles + inboundSummary.avgMiles
      : null;
  const currentCombined = outPromo.minMiles + inPromo.minMiles;

  const discountPctVsAvg =
    avgCombined && avgCombined > 0
      ? Number((((avgCombined - currentCombined) / avgCombined) * 100).toFixed(2))
      : null;

  const hitsOutboundTarget =
    input.maxTargetOutboundMiles != null && outPromo.minMiles <= input.maxTargetOutboundMiles;
  const hitsInboundTarget =
    input.maxTargetInboundMiles != null && inPromo.minMiles <= input.maxTargetInboundMiles;
  const hitsTarget = hitsOutboundTarget && hitsInboundTarget;
  const hitsDiscount =
    discountPctVsAvg != null && discountPctVsAvg >= input.minDiscountPct;

  if (!hitsTarget && !hitsDiscount) {
    return null;
  }

  const outboundDatesText = compressPromotionalDates(outPromo.dates);
  const inboundDatesText = compressPromotionalDates(inPromo.dates);
  if (!outboundDatesText || !inboundDatesText) return null;

  const airline = outPromo.airline || input.defaultAirline;
  const outboundBrl = computeLegBrl(outPromo.minMiles, input.milheiroBrl);
  const inboundBrl = computeLegBrl(inPromo.minMiles, input.milheiroBrl);
  const totalBrl = Number((outboundBrl + inboundBrl).toFixed(2));

  const dedupSource = [
    input.routeId,
    input.program,
    input.cabin,
    outPromo.minMiles,
    inPromo.minMiles,
    outboundDatesText,
    inboundDatesText,
  ].join("|");
  const dedupHash = crypto.createHash("sha256").update(dedupSource).digest("hex");

  const formattedMessage = formatDealMessage({
    cabin: input.cabin,
    originCity: input.originCity,
    originIata: input.originIata,
    destinationCity: input.destinationCity,
    destinationIata: input.destinationIata,
    destinationCountryFlag: input.destinationCountryFlag,
    airline,
    program: input.program,
    outboundMiles: outPromo.minMiles,
    inboundMiles: inPromo.minMiles,
    outboundDatesText,
    inboundDatesText,
    milheiroBrl: input.milheiroBrl,
    emitLinkUrl: input.emitLinkUrl ?? env.EMIT_LINK_URL,
    supportNote: input.supportNote ?? env.SUPPORT_NOTE,
  });

  return {
    routeId: input.routeId,
    program: input.program,
    airline,
    cabin: input.cabin,
    outboundMiles: outPromo.minMiles,
    inboundMiles: inPromo.minMiles,
    outboundDatesText,
    inboundDatesText,
    milheiroBrl: input.milheiroBrl,
    outboundBrl,
    inboundBrl,
    totalBrl,
    discountPctVsAvg,
    dedupHash,
    formattedMessage,
  };
}

export async function detectAndQueueDeals(): Promise<{
  evaluated: number;
  queued: number;
  skippedCooldown: number;
}> {
  const routes = await prisma.monitoredRoute.findMany({ where: { active: true } });
  const programs = await prisma.programConfig.findMany({ where: { enabled: true } });

  const lookbackSince = new Date(Date.now() - env.HISTORY_LOOKBACK_DAYS * 86_400_000);
  const cooldownSince = new Date(Date.now() - env.ALERT_COOLDOWN_HOURS * 3_600_000);
  const todayIso = new Date().toISOString().slice(0, 10);

  let evaluated = 0;
  let queued = 0;
  let skippedCooldown = 0;

  for (const route of routes) {
    for (const prog of programs) {
      if (prog.program === "ECONOMILHA") continue;
      evaluated += 1;

      const rows = await prisma.fareSnapshot.findMany({
        where: {
          routeId: route.id,
          program: prog.program,
          cabin: route.cabin,
          scrapedAt: { gte: lookbackSince },
          travelDate: { gte: new Date(`${todayIso}T00:00:00.000Z`) },
        },
        orderBy: { scrapedAt: "asc" },
      });

      const deal = evaluateRouteOpportunity({
        routeId: route.id,
        originIata: route.originIata,
        originCity: route.originCity,
        destinationIata: route.destinationIata,
        destinationCity: route.destinationCity,
        destinationCountryFlag: route.destinationCountryFlag,
        cabin: route.cabin,
        program: prog.program,
        defaultAirline: prog.airlineName,
        milheiroBrl: Number(prog.milheiroBrl),
        maxTargetOutboundMiles: route.maxTargetOutboundMiles,
        maxTargetInboundMiles: route.maxTargetInboundMiles,
        minDiscountPct: route.minDiscountPct,
        snapshots: rows.map((r) => ({
          direction: r.direction,
          travelDate: r.travelDate.toISOString().slice(0, 10),
          miles: r.miles,
          airline: r.airline,
          scrapedAt: r.scrapedAt,
        })),
      });

      if (!deal) continue;

      const existing = await prisma.dealAlert.findFirst({
        where: {
          dedupHash: deal.dedupHash,
          createdAt: { gte: cooldownSince },
        },
      });

      if (existing) {
        skippedCooldown += 1;
        continue;
      }

      await prisma.dealAlert.create({
        data: {
          routeId: deal.routeId,
          program: deal.program,
          airline: deal.airline,
          cabin: deal.cabin,
          outboundMiles: deal.outboundMiles,
          inboundMiles: deal.inboundMiles,
          outboundDatesText: deal.outboundDatesText,
          inboundDatesText: deal.inboundDatesText,
          milheiroBrl: deal.milheiroBrl,
          outboundBrl: deal.outboundBrl,
          inboundBrl: deal.inboundBrl,
          totalBrl: deal.totalBrl,
          discountPctVsAvg: deal.discountPctVsAvg,
          dedupHash: deal.dedupHash,
          formattedMessage: deal.formattedMessage,
          status: "QUEUED",
          scheduledFor: new Date(),
        },
      });
      queued += 1;
    }
  }

  return { evaluated, queued, skippedCooldown };
}
