import fs from "node:fs";
import path from "node:path";
import { BrazilRegion, ProgramCode } from "@prisma/client";
import { env } from "../config/env.js";
import { prisma } from "../db/prisma.js";
import {
  type RouteProgramOfferSummary,
  summarizeRouteProgramOffer,
} from "../services/deal-detector.js";
import { verifyAndHealRoutine } from "../services/routine-verifier.js";
import {
  computeLegBrl,
  formatBrlCurrency,
  formatDealMessage,
  formatMilesPtBr,
} from "../services/whatsapp-formatter.js";

const PROGRAM_DISPLAY: Record<ProgramCode, string> = {
  SMILES: "Smiles",
  TUDOAZUL: "TudoAzul",
  LATAM_PASS: "LATAM Pass",
  ECONOMILHA: "EconoMilha",
};

const DESTINATIONS_DIR = path.resolve(process.cwd(), "public", "destinations");

export function resolveDestinationImageUrl(
  destinationIata: string,
  storedImageUrl?: string | null,
): string | null {
  if (storedImageUrl) return storedImageUrl;
  const code = destinationIata.toUpperCase().replace(/[^A-Z0-9_-]/g, "");
  if (!code) return null;
  for (const ext of ["jpg", "jpeg", "png", "webp"]) {
    const candidate = path.join(DESTINATIONS_DIR, `${code}.${ext}`);
    if (fs.existsSync(candidate)) {
      return `/assets/destinations/${code}.${ext}`;
    }
  }
  return null;
}

function formatPtShortDate(isoDate: string): string {
  const parts = isoDate.slice(0, 10).split("-");
  if (parts.length !== 3) return isoDate;
  const months = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
  const mIdx = Number.parseInt(parts[1], 10) - 1;
  const yrShort = parts[0].slice(2);
  return `${months[mIdx] ?? parts[1]}/${yrShort}:${parts[2]}`;
}

function makeOfferKey(routeId: string, program: ProgramCode, cabin: "ECONOMICA" | "EXECUTIVA") {
  return `${routeId}|${program}|${cabin}`;
}

interface SnapshotWithRoute {
  id: string;
  routeId: string;
  program: ProgramCode;
  airline: string;
  cabin: "ECONOMICA" | "EXECUTIVA";
  direction: "OUTBOUND" | "INBOUND";
  travelDate: Date;
  miles: number;
  taxesBrl: unknown;
  stops: number | null;
  flightCode: string | null;
  sourceMode: string;
  scrapedAt: Date;
  route: {
    id: string;
    originIata: string;
    originCity: string;
    destinationIata: string;
    destinationCity: string;
    destinationCountryFlag: string;
    region: BrazilRegion;
    imageUrl: string | null;
    cabin: "ECONOMICA" | "EXECUTIVA";
  };
}

function aggregateOfferSummariesFromRows(
  rows: SnapshotWithRoute[],
  milheiroByProgram: Map<ProgramCode, number>,
): Map<string, { summary: RouteProgramOfferSummary; sample: SnapshotWithRoute }> {
  const grouped = new Map<string, SnapshotWithRoute[]>();
  for (const row of rows) {
    const key = makeOfferKey(row.routeId, row.program, row.cabin);
    const list = grouped.get(key) ?? [];
    list.push(row);
    grouped.set(key, list);
  }

  const result = new Map<string, { summary: RouteProgramOfferSummary; sample: SnapshotWithRoute }>();
  for (const [key, groupRows] of grouped.entries()) {
    const sample = groupRows[0];
    const milheiroBrl = milheiroByProgram.get(sample.program) ?? 18;
    const summary = summarizeRouteProgramOffer({
      routeId: sample.routeId,
      originIata: sample.route.originIata,
      originCity: sample.route.originCity,
      destinationIata: sample.route.destinationIata,
      destinationCity: sample.route.destinationCity,
      destinationCountryFlag: sample.route.destinationCountryFlag,
      cabin: sample.cabin,
      program: sample.program,
      defaultAirline: sample.airline,
      milheiroBrl,
      snapshots: groupRows.map((r) => ({
        direction: r.direction,
        travelDate: r.travelDate.toISOString().slice(0, 10),
        miles: r.miles,
        airline: r.airline,
        scrapedAt: r.scrapedAt,
        taxesBrl: r.taxesBrl !== null && r.taxesBrl !== undefined ? Number(r.taxesBrl) : null,
        flightCode: r.flightCode,
      })),
    });
    if (summary) {
      result.set(key, { summary, sample });
    }
  }
  return result;
}

async function fetchOfferSummariesForRoutes(
  routeIds: string[],
  milheiroByProgram: Map<ProgramCode, number>,
) {
  if (routeIds.length === 0) {
    return new Map<string, { summary: RouteProgramOfferSummary; sample: SnapshotWithRoute }>();
  }
  const todayIso = new Date().toISOString().slice(0, 10);
  const lookbackDays = Math.max(env.HISTORY_LOOKBACK_DAYS, 365);
  const lookbackSince = new Date(Date.now() - lookbackDays * 86_400_000);
  const rows = await prisma.fareSnapshot.findMany({
    where: {
      routeId: { in: [...new Set(routeIds)] },
      scrapedAt: { gte: lookbackSince },
      travelDate: { gte: new Date(`${todayIso}T00:00:00.000Z`) },
    },
    include: { route: true },
    orderBy: [{ miles: "asc" }, { scrapedAt: "desc" }],
  });
  return aggregateOfferSummariesFromRows(rows, milheiroByProgram);
}

function buildSnapshotView(
  s: SnapshotWithRoute,
  milheiroByProgram: Map<ProgramCode, number>,
  offerSummary?: RouteProgramOfferSummary,
) {
  const milheiroBrl = milheiroByProgram.get(s.program) ?? 18;
  const taxesBrl = s.taxesBrl !== null && s.taxesBrl !== undefined ? Number(s.taxesBrl) : null;
  const legBrl = computeLegBrl(s.miles, milheiroBrl);
  const estimatedBrl = Number((legBrl + (taxesBrl ?? 0)).toFixed(2));
  const travelIso = s.travelDate.toISOString().slice(0, 10);
  const fallbackDateText = formatPtShortDate(travelIso);

  const outboundMiles = offerSummary ? offerSummary.outboundMiles : s.miles;
  const inboundMiles = offerSummary?.inboundMiles ?? null;
  const outboundDatesText = offerSummary
    ? offerSummary.outboundDatesText
    : s.direction === "OUTBOUND"
      ? fallbackDateText
      : "Aguardando coleta de ida";
  const inboundDatesText = offerSummary
    ? offerSummary.inboundDatesText
    : s.direction === "INBOUND"
      ? fallbackDateText
      : "Aguardando coleta de volta";
  const outboundBrl = offerSummary ? offerSummary.outboundBrl : legBrl;
  const inboundBrl = offerSummary ? offerSummary.inboundBrl : s.direction === "INBOUND" ? legBrl : null;
  const totalRoundBrl = offerSummary
    ? offerSummary.totalRoundBrl
    : Number((legBrl * 2).toFixed(2));
  const isRoundTripComplete = offerSummary ? offerSummary.isRoundTripComplete : false;

  const imageUrl = resolveDestinationImageUrl(s.route.destinationIata, s.route.imageUrl);
  const whatsappText =
    offerSummary?.formattedMessage ??
    formatDealMessage({
      cabin: s.cabin,
      originCity: s.route.originCity,
      originIata: s.route.originIata,
      destinationCity: s.route.destinationCity,
      destinationIata: s.route.destinationIata,
      destinationCountryFlag: s.route.destinationCountryFlag,
      airline: s.airline,
      program: s.program,
      outboundMiles,
      inboundMiles: inboundMiles ?? outboundMiles,
      outboundDatesText,
      inboundDatesText,
      milheiroBrl,
      emitLinkUrl: env.EMIT_LINK_URL,
      supportNote: env.SUPPORT_NOTE,
    });

  return {
    id: s.id,
    routeId: s.routeId,
    region: s.route.region,
    route: `${s.route.originIata} -> ${s.route.destinationIata}`,
    originIata: s.route.originIata,
    originCity: s.route.originCity,
    destinationIata: s.route.destinationIata,
    destinationCity: s.route.destinationCity,
    destinationCountryFlag: s.route.destinationCountryFlag,
    imageUrl,
    program: s.program,
    programLabel: PROGRAM_DISPLAY[s.program],
    airline: offerSummary?.airline ?? s.airline,
    cabin: s.cabin,
    direction: s.direction,
    travelDate: travelIso,
    outboundDatesText,
    inboundDatesText,
    outboundDatesCount: offerSummary ? offerSummary.outboundDatesCount : s.direction === "OUTBOUND" ? 1 : 0,
    inboundDatesCount: offerSummary ? offerSummary.inboundDatesCount : s.direction === "INBOUND" ? 1 : 0,
    isRoundTripComplete,
    outboundMiles,
    inboundMiles,
    outboundBrl,
    inboundBrl,
    totalRoundBrl,
    flightCode: s.flightCode,
    miles: s.miles,
    milheiroBrl,
    legBrl,
    taxesBrl,
    estimatedBrl,
    stops: s.stops,
    sourceMode: s.sourceMode,
    scrapedAt: s.scrapedAt.toISOString(),
    emitLinkUrl: env.EMIT_LINK_URL,
    supportNote: env.SUPPORT_NOTE,
    whatsappText,
  };
}

/**
 * Aggregates KPIs, lowest fare per region (24h), multi-date route offers, program status, and deals.
 */
export async function getDashboardSummary() {
  const since24h = new Date(Date.now() - 24 * 3_600_000);
  const lookbackDays = Math.max(env.HISTORY_LOOKBACK_DAYS, 365);
  const sinceHistory = new Date(Date.now() - lookbackDays * 86_400_000);
  const todayIso = new Date().toISOString().slice(0, 10);
  const allRegions = Object.values(BrazilRegion);

  const [routes, programs, deals, dealsTotalCount, routine, recentHistoryRows, ...regionBestRows] = await Promise.all([
    prisma.monitoredRoute.findMany({
      where: { active: true },
      orderBy: [
        { lastScannedAt: { sort: "desc", nulls: "last" } },
        { priority: "asc" },
        { region: "asc" },
        { destinationCity: "asc" },
      ],
    }),
    prisma.programConfig.findMany({
      where: { program: { not: "ECONOMILHA" } },
      orderBy: { program: "asc" },
    }),
    prisma.dealAlert.findMany({
      include: { route: true },
      orderBy: { createdAt: "desc" },
      take: 200,
    }),
    prisma.dealAlert.count(),
    verifyAndHealRoutine({ live: false, readOnly: true }),
    prisma.fareSnapshot.findMany({
      where: {
        scrapedAt: { gte: sinceHistory },
        travelDate: { gte: new Date(`${todayIso}T00:00:00.000Z`) },
      },
      include: { route: true },
      orderBy: [{ miles: "asc" }, { scrapedAt: "desc" }],
    }),
    ...allRegions.map(async (region) => {
      const recent = await prisma.fareSnapshot.findFirst({
        where: {
          scrapedAt: { gte: since24h },
          route: { region },
        },
        include: { route: true },
        orderBy: [{ miles: "asc" }, { scrapedAt: "desc" }],
      });
      if (recent) return { row: recent, isRecent24h: true };
      const historical = await prisma.fareSnapshot.findFirst({
        where: {
          scrapedAt: { gte: sinceHistory },
          travelDate: { gte: new Date(`${todayIso}T00:00:00.000Z`) },
          route: { region },
        },
        include: { route: true },
        orderBy: [{ miles: "asc" }, { scrapedAt: "desc" }],
      });
      return historical ? { row: historical, isRecent24h: false } : null;
    }),
  ]);

  const milheiroByProgram = new Map(
    programs.map((p) => [p.program, Number(p.milheiroBrl)]),
  );

  const latestDealByOfferKey = new Map<string, (typeof deals)[number]>();
  for (const deal of deals) {
    const key = makeOfferKey(deal.routeId, deal.program, deal.cabin);
    if (!latestDealByOfferKey.has(key)) {
      latestDealByOfferKey.set(key, deal);
    }
  }

  const aggregatedOffers = aggregateOfferSummariesFromRows(recentHistoryRows, milheiroByProgram);

  const attachDealMeta = (
    view: ReturnType<typeof buildSnapshotView>,
    offerKey: string,
  ) => {
    const deal = latestDealByOfferKey.get(offerKey);
    return {
      ...view,
      isDetectedDeal: Boolean(deal),
      dealId: deal?.id ?? null,
      dealStatus: deal?.status ?? null,
      dealDiscountPct:
        deal?.discountPctVsAvg !== null && deal?.discountPctVsAvg !== undefined
          ? Number(deal.discountPctVsAvg)
          : null,
      dealDetectedAt: deal ? deal.createdAt.toISOString() : null,
    };
  };

  const bestByRegion = regionBestRows
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
    .map(({ row, isRecent24h }) => {
      const offerKey = makeOfferKey(row.routeId, row.program, row.cabin);
      const offer = aggregatedOffers.get(offerKey)?.summary;
      return {
        ...attachDealMeta(buildSnapshotView(row, milheiroByProgram, offer), offerKey),
        isRecent24h,
      };
    });

  const routeOffers = [...aggregatedOffers.entries()]
    .map(([offerKey, { summary, sample }]) =>
      attachDealMeta(buildSnapshotView(sample, milheiroByProgram, summary), offerKey),
    )
    .sort((a, b) => {
      if (a.isRoundTripComplete !== b.isRoundTripComplete) {
        return a.isRoundTripComplete ? -1 : 1;
      }
      const aTotalDates = a.outboundDatesCount + a.inboundDatesCount;
      const bTotalDates = b.outboundDatesCount + b.inboundDatesCount;
      if (bTotalDates !== aTotalDates) return bTotalDates - aTotalDates;
      return a.totalRoundBrl - b.totalRoundBrl;
    })
    .slice(0, 250);

  return {
    generatedAt: new Date().toISOString(),
    routine,
    dealsTotalCount,
    bestByRegion,
    routeOffers,
    programs: programs.map((p) => ({
      program: p.program,
      displayName: p.displayName,
      airlineName: p.airlineName,
      milheiroBrl: Number(p.milheiroBrl),
      enabled: p.enabled,
      failureCount: p.failureCount,
      circuitOpenUntil: p.circuitOpenUntil,
      lastSuccessAt: p.lastSuccessAt,
      lastError: p.lastError ? p.lastError.split("\n")[0].slice(0, 140) : null,
    })),
    routes: routes.map((r) => ({
      id: r.id,
      route: `${r.originIata} -> ${r.destinationIata}`,
      originCity: r.originCity,
      destinationCity: r.destinationCity,
      region: r.region,
      cabin: r.cabin,
      priority: r.priority,
      maxTargetOutboundMiles: r.maxTargetOutboundMiles,
      imageUrl: resolveDestinationImageUrl(r.destinationIata, r.imageUrl),
      lastScannedAt: r.lastScannedAt,
    })),
    deals,
  };
}

/**
 * Returns server-side paginated FareSnapshots filtered optionally by BrazilRegion.
 */
export async function getPaginatedSnapshots(params: {
  region?: string;
  page?: number;
  pageSize?: number;
}) {
  const pageSize = Math.min(100, Math.max(5, Number(params.pageSize) || 20));
  const requestedPage = Math.max(1, Number(params.page) || 1);

  const regionValid =
    params.region && Object.values(BrazilRegion).includes(params.region as BrazilRegion)
      ? (params.region as BrazilRegion)
      : undefined;

  const where = regionValid ? { route: { region: regionValid } } : undefined;

  const [total, programs] = await Promise.all([
    prisma.fareSnapshot.count({ where }),
    prisma.programConfig.findMany({
      where: { program: { not: "ECONOMILHA" } },
      orderBy: { program: "asc" },
    }),
  ]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);

  const rows = await prisma.fareSnapshot.findMany({
    where,
    include: { route: true },
    orderBy: [{ scrapedAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * pageSize,
    take: pageSize,
  });

  const milheiroByProgram = new Map(
    programs.map((p) => [p.program, Number(p.milheiroBrl)]),
  );

  const aggregatedOffers = await fetchOfferSummariesForRoutes(
    rows.map((r) => r.routeId),
    milheiroByProgram,
  );

  return {
    page,
    pageSize,
    total,
    totalPages,
    region: regionValid ?? "ALL",
    items: rows.map((row) =>
      buildSnapshotView(
        row,
        milheiroByProgram,
        aggregatedOffers.get(makeOfferKey(row.routeId, row.program, row.cabin))?.summary,
      ),
    ),
  };
}

/**
 * Syncs missing MonitoredRoute.imageUrl records with generated local destination postcards.
 */
export async function syncRouteImagesFromDisk(): Promise<number> {
  const routes = await prisma.monitoredRoute.findMany();
  let updated = 0;
  for (const r of routes) {
    const resolved = resolveDestinationImageUrl(r.destinationIata, null);
    if (resolved && r.imageUrl !== resolved) {
      await prisma.monitoredRoute.update({
        where: { id: r.id },
        data: { imageUrl: resolved },
      });
      updated += 1;
    }
  }
  return updated;
}

export { computeLegBrl, formatBrlCurrency, formatMilesPtBr };

/**
 * Renders the self-contained Radar Milhas monitoring UI served at GET /.
 */
export function renderDashboardHtml(): string {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Radar Milhas | Painel de Coletas e Monitoramento</title>
  <style>
    :root {
      --bg: #0b1120;
      --panel: #111a2e;
      --panel-2: #17233c;
      --border: #253454;
      --text: #e2e8f0;
      --muted: #94a3b8;
      --accent: #38bdf8;
      --ok: #22c55e;
      --warn: #f59e0b;
      --bad: #ef4444;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.45;
    }
    .wrap { max-width: 1240px; margin: 0 auto; padding: 24px 18px 56px; }
    header {
      display: flex; flex-wrap: wrap; gap: 14px; align-items: center; justify-content: space-between;
      margin-bottom: 22px; padding-bottom: 16px; border-bottom: 1px solid var(--border);
    }
    h1 { font-size: 22px; margin: 0; letter-spacing: -0.02em; }
    .sub { color: var(--muted); font-size: 13px; margin-top: 4px; }
    .actions { display: flex; gap: 10px; flex-wrap: wrap; }
    button, select {
      background: var(--panel-2); color: var(--text); border: 1px solid var(--border);
      border-radius: 8px; padding: 8px 13px; font-size: 13px; font-weight: 600; cursor: pointer;
    }
    button.primary { background: #0284c7; border-color: #0369a1; color: #fff; }
    button:disabled { opacity: 0.45; cursor: not-allowed; }
    .kpis {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px;
      margin-bottom: 22px;
    }
    .card {
      background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px;
      position: relative;
    }
    .card.clickable {
      cursor: pointer; transition: border-color 0.15s, transform 0.15s, box-shadow 0.15s;
    }
    .card.clickable:hover { border-color: var(--accent); transform: translateY(-1px); }
    .card.clickable.active-filter { border-color: #0284c7; box-shadow: 0 0 0 1px #0284c7; }
    .kpi-head {
      display: flex; align-items: center; justify-content: space-between; gap: 6px;
    }
    .kpi-label { font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
    .kpi-val { font-size: 24px; font-weight: 700; margin-top: 6px; }
    .kpi-tip {
      position: relative; display: inline-flex; align-items: center; justify-content: center;
      width: 18px; height: 18px; border-radius: 999px; font-size: 11px; font-weight: 700;
      background: var(--panel-2); border: 1px solid var(--border); color: var(--muted);
      cursor: help; flex-shrink: 0; outline: none;
    }
    .kpi-tip:hover, .kpi-tip:focus { color: var(--accent); border-color: var(--accent); }
    .tip-box {
      position: absolute; top: calc(100% + 8px); right: -8px; width: 230px; z-index: 40;
      padding: 9px 11px; border-radius: 8px; font-size: 12px; font-weight: 400;
      text-transform: none; letter-spacing: normal; line-height: 1.4;
      background: #0f172a; color: #f8fafc; border: 1px solid #334155;
      box-shadow: 0 10px 25px rgba(0, 0, 0, 0.45);
      opacity: 0; visibility: hidden; pointer-events: none; transition: opacity 0.14s ease;
    }
    .kpi-tip:hover .tip-box, .kpi-tip:focus .tip-box { opacity: 1; visibility: visible; }
    .section { margin-bottom: 24px; }
    .section-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 10px; flex-wrap: wrap; }
    h2 { font-size: 16px; margin: 0; }
    .pills { display: flex; gap: 6px; flex-wrap: wrap; }
    .pill {
      padding: 6px 11px; border-radius: 999px; font-size: 12px; font-weight: 600;
      background: var(--panel); border: 1px solid var(--border); color: var(--muted); cursor: pointer;
    }
    .pill.active { background: #0284c7; border-color: #0284c7; color: #fff; }
    .region-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; }
    .region-card {
      background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 14px;
      cursor: pointer; transition: border-color 0.15s, transform 0.15s;
    }
    .region-card:hover { border-color: var(--accent); transform: translateY(-1px); }
    .region-thumb {
      width: 100%; height: 112px; object-fit: cover; border-radius: 8px; margin-bottom: 10px;
      background: var(--panel-2); display: block;
    }
    .badge {
      display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600;
      background: var(--panel-2); color: var(--accent); border: 1px solid var(--border);
    }
    .badge.ok { color: var(--ok); }
    .badge.warn { color: var(--warn); }
    .badge.bad { color: var(--bad); }
    .badge.deal { background: rgba(16, 185, 129, 0.14); color: #34d399; border-color: rgba(16, 185, 129, 0.45); }
    table { width: 100%; border-collapse: collapse; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; overflow: hidden; }
    th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid var(--border); font-size: 13px; }
    th { background: var(--panel-2); color: var(--muted); font-weight: 600; font-size: 12px; text-transform: uppercase; }
    tbody tr.flight-row { cursor: pointer; transition: background 0.12s; }
    tbody tr.flight-row:hover { background: rgba(56, 189, 248, 0.08); }
    tr:last-child td { border-bottom: none; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .empty { color: var(--muted); padding: 18px; text-align: center; font-size: 13px; }
    #actionStatus { font-size: 13px; color: var(--accent); margin-bottom: 14px; min-height: 18px; }
    .pager {
      display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between;
      margin-top: 12px; padding: 10px 14px; background: var(--panel); border: 1px solid var(--border); border-radius: 10px;
      font-size: 13px;
    }
    .pager-controls { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
    .pager button.active-page { background: #0284c7; border-color: #0284c7; color: #fff; }
    .modal-backdrop {
      position: fixed; inset: 0; background: rgba(2, 6, 23, 0.78); backdrop-filter: blur(4px);
      display: none; align-items: center; justify-content: center; padding: 18px; z-index: 9999;
    }
    .modal-backdrop.open { display: flex; }
    .modal-shell {
      width: 100%; max-width: 470px; max-height: 92vh; overflow-y: auto;
      background: #0b141a; border: 1px solid #233138; border-radius: 14px; padding: 14px;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.65);
    }
    .modal-top {
      display: flex; align-items: center; justify-content: space-between; padding: 4px 4px 12px;
      color: #e9edef; font-size: 13px; border-bottom: 1px solid #202c33; margin-bottom: 12px;
    }
    .wa-bubble {
      background: #ffffff; color: #111b21; border-radius: 10px; padding: 8px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
      font-size: 13.5px; line-height: 1.42; box-shadow: 0 1px 2px rgba(0,0,0,0.2);
    }
    .wa-sender {
      display: flex; justify-content: space-between; align-items: center;
      font-size: 12.5px; padding: 2px 4px 6px;
    }
    .wa-sender-name { color: #9b1c31; font-weight: 600; }
    .wa-sender-phone { color: #667781; font-size: 12px; }
    .wa-photo {
      width: 100%; max-height: 220px; object-fit: cover; border-radius: 8px; display: block;
      margin-bottom: 8px; background: #e2e8f0;
    }
    .wa-body { padding: 2px 6px 4px; word-break: break-word; }
    .wa-body p { margin: 0 0 8px; }
    .wa-body p:last-child { margin-bottom: 0; }
    .wa-link { color: #027eb5; text-decoration: underline; }
    .wa-time { text-align: right; color: #667781; font-size: 11px; padding: 2px 6px 0; }
    .modal-actions {
      display: flex; gap: 10px; justify-content: flex-end; margin-top: 12px; padding-top: 10px;
      border-top: 1px solid #202c33;
    }
    .docs-note {
      background: var(--panel); border: 1px solid var(--border); border-left: 3px solid var(--ok);
      border-radius: 10px; padding: 12px 15px; margin-bottom: 14px; font-size: 13px; color: var(--text);
    }
    .docs-grid {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 12px;
    }
    .doc-card {
      background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px;
      display: flex; flex-direction: column; gap: 8px;
    }
    .doc-title-row {
      display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
    }
    .method-get {
      display: inline-block; padding: 2px 8px; border-radius: 6px; font-size: 11px; font-weight: 700;
      background: rgba(34, 197, 94, 0.14); color: var(--ok); border: 1px solid rgba(34, 197, 94, 0.35);
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    .doc-endpoint {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; color: var(--accent);
      word-break: break-all;
    }
    .doc-when { font-size: 13px; color: var(--text); }
    .doc-params { font-size: 12px; color: var(--muted); }
    pre.code-block {
      margin: 0; padding: 10px 12px; border-radius: 8px; background: #070c18;
      border: 1px solid var(--border); color: #cbd5e1; font-size: 12px; line-height: 1.45;
      overflow-x: auto; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    .copy-mini {
      padding: 4px 9px; font-size: 11px; border-radius: 6px;
    }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>Radar Milhas — Painel de Coletas</h1>
        <div class="sub" id="lastUpdated">Carregando dados do PostgreSQL...</div>
      </div>
      <div class="actions">
        <button id="btnRefresh" onclick="refreshAll()">Atualizar painel</button>
        <button id="btnVerify" class="primary" onclick="runVerify()">Verificar status da rotina</button>
      </div>
    </header>

    <div id="actionStatus"></div>
    <div class="kpis" id="kpis"></div>

    <div class="section">
      <div class="section-head">
        <h2>Menor tarifa coletada por regiao</h2>
        <span class="sub">Ultimas 24h em destaque; regioes sem coleta hoje exibem o menor historico ativo</span>
      </div>
      <div class="region-grid" id="regionCards"></div>
    </div>

    <div class="section" id="routeOffersSection">
      <div class="section-head">
        <div>
          <h2>Ofertas Multi-Datas por Rota (Ida e Volta)</h2>
          <div class="sub">Rotas completas e com mais datas aparecem primeiro — clique em uma linha para abrir o modelo WhatsApp</div>
        </div>
        <div class="pills" id="offerFilterPills"></div>
      </div>
      <div class="actions" style="margin-bottom:10px">
        <select id="offerRegionFilter" onchange="setOfferRegion(this.value)">
          <option value="ALL">Todas as regioes</option>
          <option value="NORTE">Norte</option>
          <option value="NORDESTE">Nordeste</option>
          <option value="CENTRO_OESTE">Centro-Oeste</option>
          <option value="SUDESTE">Sudeste</option>
          <option value="SUL">Sul</option>
          <option value="INTERNACIONAL">Internacional</option>
        </select>
        <select id="offerProgramFilter" onchange="setOfferProgram(this.value)">
          <option value="ALL">Todos os programas</option>
          <option value="SMILES">Smiles</option>
          <option value="LATAM_PASS">LATAM Pass</option>
          <option value="TUDOAZUL">TudoAzul</option>
        </select>
        <input id="offerSearchInput" type="search" placeholder="Filtrar rota ou cidade (ex: VIX, EZE, Lima)..." oninput="setOfferSearch(this.value)" style="background:var(--panel-2);color:var(--text);border:1px solid var(--border);border-radius:8px;padding:8px 12px;font-size:13px;min-width:260px" />
      </div>
      <div style="overflow-x:auto">
        <table>
          <thead>
            <tr>
              <th>Regiao</th>
              <th>Rota</th>
              <th>Programa</th>
              <th>Ida / Volta (Milhas)</th>
              <th>Datas de Ida</th>
              <th>Datas de Volta</th>
              <th>Total Ida+Volta</th>
            </tr>
          </thead>
          <tbody id="routeOffersBody"></tbody>
        </table>
      </div>
    </div>

    <div class="section">
      <div class="section-head">
        <h2>Voos coletados</h2>
        <div class="pills" id="regionPills"></div>
      </div>
      <div style="overflow-x:auto">
        <table>
          <thead>
            <tr>
              <th>Regiao</th>
              <th>Rota</th>
              <th>Programa</th>
              <th>Data</th>
              <th>Voo / Horario</th>
              <th>Milhas</th>
              <th>Taxas</th>
              <th>Total Est.</th>
              <th>Paradas</th>
              <th>Coletado em</th>
            </tr>
          </thead>
          <tbody id="snapshotsBody"></tbody>
        </table>
      </div>
      <div class="pager" id="pagerBar"></div>
    </div>

    <div class="section">
      <div class="section-head">
        <h2>Programas monitorados e Circuit Breakers</h2>
      </div>
      <div style="overflow-x:auto">
        <table>
          <thead>
            <tr>
              <th>Programa</th>
              <th>Milheiro (BRL)</th>
              <th>Status</th>
              <th>Falhas</th>
              <th>Ultimo Sucesso</th>
              <th>Ultimo Erro</th>
            </tr>
          </thead>
          <tbody id="programsBody"></tbody>
        </table>
      </div>
    </div>

    <div class="section" id="apiDocs">
      <div class="section-head">
        <h2>Documentacao da API Publica (GET — Somente Leitura)</h2>
        <span class="sub">Base URL: <code class="mono">https://milhas.hubagy.com</code></span>
      </div>

      <div class="docs-note">
        <strong>Politica de uso e protecao do servidor:</strong> todas as rotas <code class="mono">GET</code> abaixo sao publicas para leitura das tarifas com limite de <strong>60 requisicoes/minuto por IP</strong> (HTTP <code class="mono">429</code> se exceder) e paginacao maxima de 50 itens por chamada. Todas as rotas de escrita, disparos manuais (<code class="mono">POST</code>/<code class="mono">PATCH</code>), diagnosticos internos e triggers de navegador ao vivo exigem autenticacao administrativa (<code class="mono">401 Unauthorized</code> externamente).
      </div>

      <div class="docs-grid">
        <div class="doc-card">
          <div class="doc-title-row">
            <span><span class="method-get">GET</span> <span class="doc-endpoint">/dashboard/snapshots</span></span>
            <button class="copy-mini" onclick="copySnippet(this, 'curl -s &quot;https://milhas.hubagy.com/dashboard/snapshots?region=ALL&amp;page=1&amp;pageSize=20&quot;')">Copiar curl</button>
          </div>
          <div class="doc-when"><strong>Quando usar:</strong> listar as tarifas coletadas com paginacao leve, filtro por regiao, estimativa em reais pelo milheiro e texto pronto de disparo.</div>
          <div class="doc-params">Query: <code class="mono">region</code> (ALL, NORTE, NORDESTE, CENTRO_OESTE, SUDESTE, SUL, INTERNACIONAL), <code class="mono">page</code> (&gt;=1), <code class="mono">pageSize</code> (5 a 50).</div>
          <pre class="code-block">curl -s "https://milhas.hubagy.com/dashboard/snapshots?region=SUDESTE&amp;page=1&amp;pageSize=20"</pre>
        </div>

        <div class="doc-card">
          <div class="doc-title-row">
            <span><span class="method-get">GET</span> <span class="doc-endpoint">/dashboard/summary</span></span>
            <button class="copy-mini" onclick="copySnippet(this, 'curl -s &quot;https://milhas.hubagy.com/dashboard/summary&quot;')">Copiar curl</button>
          </div>
          <div class="doc-when"><strong>Quando usar:</strong> montar uma visao resumida (menor tarifa das ultimas 24h por regiao + rotas ativas + programas) em uma unica requisicao.</div>
          <div class="doc-params">Sem parametros obrigatorios. Recomendado atualizar a cada 2–5 minutos (cache/polling leve).</div>
          <pre class="code-block">curl -s "https://milhas.hubagy.com/dashboard/summary"</pre>
        </div>

        <div class="doc-card">
          <div class="doc-title-row">
            <span><span class="method-get">GET</span> <span class="doc-endpoint">/oferta-voos</span></span>
            <button class="copy-mini" onclick="copySnippet(this, 'curl -s &quot;https://milhas.hubagy.com/oferta-voos?origin=GRU&amp;destination=SSA&amp;limit=20&quot;')">Copiar curl</button>
          </div>
          <div class="doc-when"><strong>Quando usar:</strong> consumir diretamente os ultimos voos coletados do LATAM Pass (<code class="mono">oferta-voos</code>), podendo filtrar por aeroporto IATA.</div>
          <div class="doc-params">Query opcional: <code class="mono">origin</code> (ex: GRU), <code class="mono">destination</code> (ex: SSA), <code class="mono">limit</code> (1 a 100).</div>
          <pre class="code-block">curl -s "https://milhas.hubagy.com/oferta-voos?origin=CGH&amp;destination=RAO&amp;limit=20"</pre>
        </div>

        <div class="doc-card">
          <div class="doc-title-row">
            <span><span class="method-get">GET</span> <span class="doc-endpoint">/routes</span></span>
            <button class="copy-mini" onclick="copySnippet(this, 'curl -s &quot;https://milhas.hubagy.com/routes?active=true&amp;region=SUDESTE&quot;')">Copiar curl</button>
          </div>
          <div class="doc-when"><strong>Quando usar:</strong> obter o catalogo de rotas monitoradas e os respectivos <code class="mono">id</code> (<code class="mono">routeId</code>), metas de milhas e data da ultima coleta.</div>
          <div class="doc-params">Query opcional: <code class="mono">active=true|false</code>, <code class="mono">region</code>.</div>
          <pre class="code-block">curl -s "https://milhas.hubagy.com/routes?active=true&amp;region=NORDESTE"</pre>
        </div>

        <div class="doc-card">
          <div class="doc-title-row">
            <span><span class="method-get">GET</span> <span class="doc-endpoint">/history/:routeId</span> &amp; <span class="doc-endpoint">/archive/snapshots</span></span>
            <button class="copy-mini" onclick="copySnippet(this, 'curl -s &quot;https://milhas.hubagy.com/history/ROUTE_ID?program=LATAM_PASS&amp;includeArchived=true&amp;limit=50&quot;')">Copiar curl</button>
          </div>
          <div class="doc-when"><strong>Quando usar:</strong> consultar a serie historica de precos de uma rota (use <code class="mono">includeArchived=true</code> para incluir datas ja passadas) ou navegar pela tabela antiga via <code class="mono">/archive/snapshots</code>.</div>
          <div class="doc-params">Query opcional: <code class="mono">program</code>, <code class="mono">includeArchived=true</code>, <code class="mono">limit</code> (1 a 200) ou <code class="mono">page/pageSize</code> no arquivo.</div>
          <pre class="code-block">curl -s "https://milhas.hubagy.com/archive/snapshots?page=1&amp;pageSize=20"</pre>
        </div>

        <div class="doc-card">
          <div class="doc-title-row">
            <span><span class="method-get">GET</span> <span class="doc-endpoint">/deals</span> &amp; <span class="doc-endpoint">/programs</span> &amp; <span class="doc-endpoint">/verify/routine</span></span>
            <button class="copy-mini" onclick="copySnippet(this, 'curl -s &quot;https://milhas.hubagy.com/deals?status=QUEUED&amp;limit=20&quot;')">Copiar curl</button>
          </div>
          <div class="doc-when"><strong>Quando usar:</strong> consultar alertas de ofertas abaixo da meta (<code class="mono">/deals</code>), milheiros configurados (<code class="mono">/programs</code>) e saude somente-leitura (<code class="mono">/verify/routine</code> e <code class="mono">/health</code>).</div>
          <div class="doc-params">Em <code class="mono">/deals</code>: <code class="mono">status=QUEUED|SENT|SKIPPED_COOLDOWN|FAILED</code>, <code class="mono">limit</code> (1 a 50).</div>
          <pre class="code-block">curl -s "https://milhas.hubagy.com/programs" &amp;&amp; curl -s "https://milhas.hubagy.com/verify/routine"</pre>
        </div>
      </div>
    </div>
  </div>

  <div class="modal-backdrop" id="previewModal" onclick="if (event.target === this) closePreview()">
    <div class="modal-shell">
      <div class="modal-top">
        <strong>Preview de disparo no grupo WhatsApp</strong>
        <button onclick="closePreview()" aria-label="Fechar preview">Fechar</button>
      </div>
      <div class="wa-bubble" id="waBubbleContent"></div>
      <div class="modal-actions">
        <button id="btnCopyWa" class="primary" onclick="copyWhatsappText()">Copiar texto WhatsApp</button>
      </div>
    </div>
  </div>

  <script>
    const REGION_LABELS = {
      ALL: 'Todas',
      NORTE: 'Norte',
      NORDESTE: 'Nordeste',
      CENTRO_OESTE: 'Centro-Oeste',
      SUDESTE: 'Sudeste',
      SUL: 'Sul',
      INTERNACIONAL: 'Internacional'
    };

    const REGION_ORDER = ['NORTE', 'NORDESTE', 'CENTRO_OESTE', 'SUDESTE', 'SUL', 'INTERNACIONAL'];

    let summaryData = null;
    let pageData = null;
    let selectedRegion = 'ALL';
    let offerFilterMode = 'COLLECTED_FIRST';
    let offerRegionFilter = 'ALL';
    let offerProgramFilter = 'ALL';
    let offerSearchQuery = '';
    let currentPage = 1;
    let pageSize = 20;
    let activeWhatsappText = '';
    const itemStore = new Map();

    function esc(val) {
      return String(val ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function fmtMiles(n) {
      return Number(n).toLocaleString('pt-BR');
    }

    function fmtBrl(n) {
      if (n === null || n === undefined) return '-';
      return 'R$ ' + Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    function fmtTime(iso) {
      if (!iso) return '-';
      return new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
    }

    function renderSummary() {
      if (!summaryData) return;
      const d = summaryData;
      const r = d.routine;
      document.getElementById('lastUpdated').textContent =
        'Ultima atualizacao: ' + fmtTime(d.generatedAt) + ' (Horario de Brasilia)';

      const statusClass = r.ok ? 'ok' : 'bad';
      document.getElementById('kpis').innerHTML = [
        {
          label: 'Rotas Ativas',
          val: r.activeRoutesCount,
          tip: 'Quantidade de rotas (origem e destino) ligadas e monitoradas continuamente pelo robo.'
        },
        {
          label: 'Tarifas Salvas',
          val: r.totalActiveSnapshotsCount ?? r.snapshotsLast24h,
          sub: (r.snapshotsLast24h || 0) + ' nas ultimas 24h',
          tip: 'Total de tarifas ativas preservadas no banco para voos futuros (e quantas entraram nas ultimas 24h).'
        },
        {
          label: 'Historico Arquivado',
          val: r.archivedSnapshotsCount || 0,
          tip: 'Datas de viagem ja passadas transferidas da tabela principal para a tabela historica antiga sem perda de dados.'
        },
        {
          label: 'Ofertas Detectadas',
          val: d.dealsTotalCount ?? d.deals.length,
          tip: 'Emissoes encontradas abaixo da meta de milhas ou com queda relevante frente ao historico. Clique para filtrar a tabela abaixo.',
          onClick: 'focusDetectedDeals()',
          active: offerFilterMode === 'DETECTED_DEALS'
        },
        {
          label: 'Drifts Abertos',
          val: r.unresolvedDriftsCount,
          tip: 'Drift acontece quando o site da companhia muda botoes ou layout e o robo ainda nao conseguiu se auto-corrigir.'
        },
        {
          label: 'Status da Rotina',
          val: '<span class="badge ' + statusClass + '">' + esc(r.status) + '</span>',
          tip: 'Saude geral: healthy (tudo ok), healed (corrigido automaticamente) ou degraded (requer verificacao).'
        }
      ].map(k =>
        '<div class="card' + (k.onClick ? ' clickable' : '') + (k.active ? ' active-filter' : '') + '"' + (k.onClick ? ' onclick="' + k.onClick + '"' : '') + '>' +
          '<div class="kpi-head">' +
            '<span class="kpi-label">' + k.label + '</span>' +
            '<span class="kpi-tip" tabindex="0" onclick="event.stopPropagation()" aria-label="' + esc(k.tip) + '" title="' + esc(k.tip) + '">?' +
              '<span class="tip-box">' + esc(k.tip) + '</span>' +
            '</span>' +
          '</div>' +
          '<div class="kpi-val">' + k.val + '</div>' +
          (k.sub ? '<div class="sub">' + esc(k.sub) + '</div>' : '') +
        '</div>'
      ).join('');

      const mapBest = new Map(d.bestByRegion.map(item => [item.region, item]));
      document.getElementById('regionCards').innerHTML = REGION_ORDER.map(reg => {
        const item = mapBest.get(reg);
        if (!item) {
          return '<div class="card"><span class="badge">' + esc(REGION_LABELS[reg] || reg) + '</span><div class="empty">Sem coleta nas ultimas 24h</div></div>';
        }
        itemStore.set('best:' + reg, item);
        const imgHtml = item.imageUrl
          ? '<img class="region-thumb" src="' + esc(item.imageUrl) + '" alt="' + esc(item.destinationCity) + '" onerror="this.style.display=\\'none\\'" />'
          : '';
        const dateBadgeText = item.inboundDatesCount > 0
          ? item.outboundDatesCount + 'd ida • ' + item.inboundDatesCount + 'd volta'
          : item.outboundDatesCount + 'd ida';
        const recencyBadge = item.isRecent24h === false
          ? '<span class="badge warn">' + esc(REGION_LABELS[reg] || reg) + ' (historico)</span>'
          : '<span class="badge ok">' + esc(REGION_LABELS[reg] || reg) + '</span>';
        return '<div class="region-card" onclick="openPreviewByKey(\\'best:' + reg + '\\')">' +
          imgHtml +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px">' +
            recencyBadge +
            '<span class="mono" style="font-size:11px;color:var(--muted)">' + esc(dateBadgeText) + '</span>' +
          '</div>' +
          '<div style="font-size:16px;font-weight:700;margin-top:8px">' + esc(item.route) + ' (' + esc(item.destinationCity) + ')</div>' +
          '<div style="font-size:20px;font-weight:700;color:var(--accent);margin-top:4px">' + fmtMiles(item.outboundMiles || item.miles) + ' milhas</div>' +
          '<div class="sub">' + esc(item.programLabel) + ' • ' + esc(item.flightCode || '-') + ' • Est. ' + fmtBrl(item.estimatedBrl) + '</div>' +
        '</div>';
      }).join('');

      renderRouteOffers();

      document.getElementById('programsBody').innerHTML = d.programs.map(p => {
        const badge = p.circuitOpenUntil
          ? '<span class="badge bad">Circuito Aberto</span>'
          : (p.enabled ? '<span class="badge ok">Ativo</span>' : '<span class="badge warn">Pausado</span>');
        return '<tr>' +
          '<td><strong>' + esc(p.displayName) + '</strong> <span class="sub">(' + esc(p.program) + ')</span></td>' +
          '<td>' + fmtBrl(p.milheiroBrl) + '</td>' +
          '<td>' + badge + '</td>' +
          '<td>' + esc(p.failureCount) + '</td>' +
          '<td class="sub">' + fmtTime(p.lastSuccessAt) + '</td>' +
          '<td class="sub">' + esc(p.lastError || '-') + '</td>' +
        '</tr>';
      }).join('');
    }

    function setOfferFilter(mode) {
      offerFilterMode = mode;
      renderSummary();
    }

    function focusDetectedDeals() {
      offerFilterMode = 'DETECTED_DEALS';
      renderSummary();
      const el = document.getElementById('routeOffersSection');
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    function setOfferRegion(reg) {
      offerRegionFilter = reg || 'ALL';
      renderRouteOffers();
    }

    function setOfferProgram(prog) {
      offerProgramFilter = prog || 'ALL';
      renderRouteOffers();
    }

    function setOfferSearch(q) {
      offerSearchQuery = (q || '').trim().toLowerCase();
      renderRouteOffers();
    }

    function renderRouteOffers() {
      const allOffersSource = summaryData ? (summaryData.routeOffers || []) : [];
      const detectedCount = allOffersSource.filter(o => o.isDetectedDeal).length;
      const modes = [
        { id: 'COLLECTED_FIRST', label: 'Ja coletadas (completas na frente)' },
        { id: 'DETECTED_DEALS', label: 'Ofertas detectadas (' + detectedCount + ')' },
        { id: 'COMPLETE_ONLY', label: 'Ida + Volta completas' },
        { id: 'MULTI_DATE', label: 'Varias datas (>= 3)' },
      ];
      document.getElementById('offerFilterPills').innerHTML = modes.map(m =>
        '<button class="pill ' + (offerFilterMode === m.id ? 'active' : '') + '" onclick="setOfferFilter(\\'' + m.id + '\\')">' +
          esc(m.label) +
        '</button>'
      ).join('');

      if (!summaryData) return;
      const allOffers = allOffersSource.slice();
      allOffers.sort((a, b) => {
        if (offerFilterMode === 'DETECTED_DEALS') {
          if (a.isRoundTripComplete !== b.isRoundTripComplete) return a.isRoundTripComplete ? -1 : 1;
          const aDisc = Number(a.dealDiscountPct || 0);
          const bDisc = Number(b.dealDiscountPct || 0);
          if (bDisc !== aDisc) return bDisc - aDisc;
          return Number(a.totalRoundBrl || 0) - Number(b.totalRoundBrl || 0);
        }
        if (a.isRoundTripComplete !== b.isRoundTripComplete) return a.isRoundTripComplete ? -1 : 1;
        const aTotal = (a.outboundDatesCount || 0) + (a.inboundDatesCount || 0);
        const bTotal = (b.outboundDatesCount || 0) + (b.inboundDatesCount || 0);
        if (bTotal !== aTotal) return bTotal - aTotal;
        return Number(a.totalRoundBrl || 0) - Number(b.totalRoundBrl || 0);
      });

      const filtered = allOffers.filter(o => {
        if (offerRegionFilter !== 'ALL' && o.region !== offerRegionFilter) return false;
        if (offerProgramFilter !== 'ALL' && o.program !== offerProgramFilter) return false;
        if (offerFilterMode === 'DETECTED_DEALS' && !o.isDetectedDeal) return false;
        if (offerFilterMode === 'COMPLETE_ONLY' && !o.isRoundTripComplete) return false;
        const totalDays = (o.outboundDatesCount || 0) + (o.inboundDatesCount || 0);
        if (offerFilterMode === 'MULTI_DATE' && totalDays < 3) return false;
        if (offerSearchQuery) {
          const hay = (o.route + ' ' + o.originCity + ' ' + o.destinationCity + ' ' + o.programLabel).toLowerCase();
          if (!hay.includes(offerSearchQuery)) return false;
        }
        return true;
      });

      document.getElementById('routeOffersBody').innerHTML = filtered.length
        ? filtered.map((o, idx) => {
            const key = 'offer:' + idx;
            itemStore.set(key, o);
            const inMilesStr = o.inboundMiles ? fmtMiles(o.inboundMiles) : fmtMiles(o.outboundMiles) + ' (est.)';
            const outBadge = '<span class="badge ok" style="margin-bottom:4px">' + esc(o.outboundDatesCount || 0) + 'd ida</span><br>';
            const inBadge = o.inboundDatesCount > 0
              ? '<span class="badge ok" style="margin-bottom:4px">' + esc(o.inboundDatesCount) + 'd volta</span><br>'
              : '<span class="badge warn" style="margin-bottom:4px">sem volta</span><br>';
            const discLabel = o.dealDiscountPct && Number(o.dealDiscountPct) > 0
              ? ' (-' + Number(o.dealDiscountPct).toFixed(1) + '%)'
              : '';
            const statusLabel = o.dealStatus === 'SENT' ? ' • enviada' : (o.dealStatus === 'QUEUED' ? ' • na fila' : '');
            const dealBadge = o.isDetectedDeal
              ? '<div style="margin-top:4px"><span class="badge deal">Oferta' + esc(discLabel + statusLabel) + '</span></div>'
              : '';
            return '<tr class="flight-row" onclick="openPreviewByKey(\\'' + key + '\\')">' +
              '<td><span class="badge">' + esc(REGION_LABELS[o.region] || o.region) + '</span></td>' +
              '<td class="mono">' + esc(o.route) + ' <span class="sub">(' + esc(o.destinationCity) + ')</span>' + dealBadge + '</td>' +
              '<td>' + esc(o.programLabel) + '</td>' +
              '<td><strong>' + fmtMiles(o.outboundMiles) + '</strong> / ' + esc(inMilesStr) + '</td>' +
              '<td class="mono" style="font-size:12px;white-space:pre-line">' + outBadge + esc(o.outboundDatesText) + '</td>' +
              '<td class="mono" style="font-size:12px;white-space:pre-line">' + inBadge + esc(o.inboundDatesText) + '</td>' +
              '<td><strong>' + fmtBrl(o.totalRoundBrl) + '</strong> <span class="sub">+ txs</span></td>' +
            '</tr>';
          }).join('')
        : '<tr><td colspan="7" class="empty">Nenhuma oferta encontrada para este filtro.</td></tr>';
    }

    function renderSnapshots() {
      document.getElementById('regionPills').innerHTML = ['ALL', ...REGION_ORDER].map(reg =>
        '<button class="pill ' + (selectedRegion === reg ? 'active' : '') + '" onclick="setRegion(\\'' + reg + '\\')">' +
          esc(REGION_LABELS[reg] || reg) +
        '</button>'
      ).join('');

      if (!pageData) return;
      const rows = pageData.items || [];
      for (const s of rows) {
        itemStore.set(s.id, s);
      }

      document.getElementById('snapshotsBody').innerHTML = rows.length
        ? rows.map(s => '<tr class="flight-row" onclick="openPreviewByKey(\\'' + esc(s.id) + '\\')">' +
            '<td><span class="badge">' + esc(REGION_LABELS[s.region] || s.region) + '</span></td>' +
            '<td class="mono">' + esc(s.route) + ' <span class="sub">(' + esc(s.destinationCity) + ')</span></td>' +
            '<td>' + esc(s.programLabel) + '</td>' +
            '<td class="mono">' + esc(s.travelDate) + '</td>' +
            '<td class="mono">' + esc(s.flightCode || '-') + '</td>' +
            '<td><strong>' + fmtMiles(s.miles) + '</strong></td>' +
            '<td>' + fmtBrl(s.taxesBrl) + '</td>' +
            '<td>' + fmtBrl(s.estimatedBrl) + '</td>' +
            '<td>' + (s.stops === 0 ? 'Direto' : (s.stops ?? '-')) + '</td>' +
            '<td class="sub">' + fmtTime(s.scrapedAt) + '</td>' +
          '</tr>').join('')
        : '<tr><td colspan="10" class="empty">Nenhum voo encontrado para este filtro.</td></tr>';

      const startIdx = pageData.total === 0 ? 0 : (pageData.page - 1) * pageData.pageSize + 1;
      const endIdx = Math.min(pageData.total, pageData.page * pageData.pageSize);
      const startPage = Math.max(1, pageData.page - 2);
      const endPage = Math.min(pageData.totalPages, pageData.page + 2);
      let pageButtons = '';
      for (let p = startPage; p <= endPage; p++) {
        pageButtons += '<button class="' + (p === pageData.page ? 'active-page' : '') + '" onclick="goToPage(' + p + ')">' + p + '</button>';
      }

      document.getElementById('pagerBar').innerHTML =
        '<div class="sub" style="margin:0">Mostrando <strong>' + startIdx + '–' + endIdx + '</strong> de <strong>' + pageData.total + '</strong> voos • Pagina <strong>' + pageData.page + '</strong> de <strong>' + pageData.totalPages + '</strong></div>' +
        '<div class="pager-controls">' +
          '<label class="sub" style="margin:0">Por pagina:</label>' +
          '<select onchange="changePageSize(this.value)">' +
            [10, 20, 50, 100].map(sz => '<option value="' + sz + '" ' + (sz === pageSize ? 'selected' : '') + '>' + sz + '</option>').join('') +
          '</select>' +
          '<button ' + (pageData.page <= 1 ? 'disabled' : '') + ' onclick="goToPage(1)">Primeira</button>' +
          '<button ' + (pageData.page <= 1 ? 'disabled' : '') + ' onclick="goToPage(' + (pageData.page - 1) + ')">Anterior</button>' +
          pageButtons +
          '<button ' + (pageData.page >= pageData.totalPages ? 'disabled' : '') + ' onclick="goToPage(' + (pageData.page + 1) + ')">Proxima</button>' +
          '<button ' + (pageData.page >= pageData.totalPages ? 'disabled' : '') + ' onclick="goToPage(' + pageData.totalPages + ')">Ultima</button>' +
        '</div>';
    }

    function formatMultilineHtml(txt) {
      return esc(txt || '').replace(/\\n/g, '<br>');
    }

    function openPreviewByKey(key) {
      const item = itemStore.get(key);
      if (!item) return;
      activeWhatsappText = item.whatsappText || '';
      const timeNow = new Date(item.scrapedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });
      const outMiles = item.outboundMiles ?? item.miles;
      const inMiles = item.inboundMiles ?? outMiles;
      const outBrl = item.outboundBrl ?? item.legBrl;
      const inBrl = item.inboundBrl ?? outBrl;
      const totalBrl = item.totalRoundBrl ?? (outBrl + inBrl);
      const outBrlStr = Number(outBrl).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const inBrlStr = Number(inBrl).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const totalRoundBrl = Number(totalBrl).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const milheiroStr = Number(item.milheiroBrl).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const outMilesStr = fmtMiles(outMiles);
      const inMilesStr = fmtMiles(inMiles);
      const tripLabel = item.isRoundTripComplete ? 'Ida e Volta' : 'Ida e Volta (volta estimada pela ida)';
      const flag = item.destinationCountryFlag ? ' ' + esc(item.destinationCountryFlag) : '';
      const imgHtml = item.imageUrl
        ? '<img class="wa-photo" src="' + esc(item.imageUrl) + '" alt="' + esc(item.destinationCity) + '" onerror="this.style.display=\\'none\\'" />'
        : '';

      document.getElementById('waBubbleContent').innerHTML =
        '<div class="wa-sender">' +
          '<span class="wa-sender-name">~ Radar Milhas | Central de Voos</span>' +
          '<span class="wa-sender-phone">Preview Grupo</span>' +
        '</div>' +
        imgHtml +
        '<div class="wa-body">' +
          '<p>🌟 <strong>Classe de Viagem</strong> : ' + esc(item.cabin) + '</p>' +
          '<p>🗺️ <strong>Origem</strong> : ' + esc(item.originCity) + ' (' + esc(item.originIata) + ') ✈️ <strong>Destino</strong> : ' + esc(item.destinationCity) + ' (' + esc(item.destinationIata) + ')' + flag + '</p>' +
          '<p>🏢 <strong>Companhia Aérea</strong> : ' + esc(item.airline) + '<br>' +
          '🪙 <strong>Tipo de milhas</strong> : ' + esc(item.programLabel) + '<br>' +
          '🔁 <strong>Tipo de viagem</strong> : ' + tripLabel + '<br>' +
          '💵 <strong>Valor por trecho</strong> : ' + esc(outMilesStr) + ' / ' + esc(inMilesStr) + ' Milhas ' + esc(item.programLabel) + ' + taxas' +
          (item.taxesBrl !== null ? ' (' + fmtBrl(item.taxesBrl) + ')' : '') + '</p>' +
          '<p>📅 <strong>Datas de ida</strong> :<br>' + formatMultilineHtml(item.outboundDatesText) + '</p>' +
          '<p>📅 <strong>Datas de volta</strong> :<br>' + formatMultilineHtml(item.inboundDatesText) + '</p>' +
          '<p>🤑 Média em dinheiro em nosso sistema de compra de milhas (' + esc(item.supportNote) + '):<br>' +
          'Ida: ' + esc(outMilesStr) + ' x R$ ' + esc(milheiroStr) + ' = R$ ' + esc(outBrlStr) + ' + txs<br>' +
          'Volta: ' + esc(inMilesStr) + ' x R$ ' + esc(milheiroStr) + ' = R$ ' + esc(inBrlStr) + ' + txs<br>' +
          '💲 <strong>Total Ida e Volta</strong>: R$ ' + esc(totalRoundBrl) + ' + txs</p>' +
          '<p>⭐ Quer emitir HOJE com praticidade e agilidade?<br>' +
          '👇 Preencha seu pedido aqui:<br>' +
          '📲 <span class="wa-link">' + esc(item.emitLinkUrl) + '</span></p>' +
        '</div>' +
        '<div class="wa-time">' + esc(timeNow) + '</div>';

      document.getElementById('btnCopyWa').textContent = 'Copiar texto WhatsApp';
      document.getElementById('previewModal').classList.add('open');
    }

    function closePreview() {
      document.getElementById('previewModal').classList.remove('open');
    }

    async function copyWhatsappText() {
      if (!activeWhatsappText) return;
      try {
        await navigator.clipboard.writeText(activeWhatsappText);
        document.getElementById('btnCopyWa').textContent = 'Copiado!';
      } catch {
        document.getElementById('btnCopyWa').textContent = 'Nao foi possivel copiar';
      }
    }

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closePreview();
    });

    function setRegion(reg) {
      selectedRegion = reg;
      currentPage = 1;
      loadSnapshots();
    }

    function goToPage(p) {
      currentPage = Math.max(1, p);
      loadSnapshots();
    }

    function changePageSize(sz) {
      pageSize = Number(sz) || 20;
      currentPage = 1;
      loadSnapshots();
    }

    async function loadSummary() {
      const res = await fetch('/dashboard/summary');
      summaryData = await res.json();
      renderSummary();
    }

    async function loadSnapshots() {
      const url = '/dashboard/snapshots?region=' + encodeURIComponent(selectedRegion) +
        '&page=' + currentPage + '&pageSize=' + pageSize;
      const res = await fetch(url);
      pageData = await res.json();
      renderSnapshots();
    }

    async function refreshAll() {
      const btn = document.getElementById('btnRefresh');
      btn.disabled = true;
      try {
        await Promise.all([loadSummary(), loadSnapshots()]);
      } catch (err) {
        document.getElementById('actionStatus').textContent = 'Erro ao carregar dados: ' + err.message;
      } finally {
        btn.disabled = false;
      }
    }

    async function copySnippet(btn, text) {
      try {
        await navigator.clipboard.writeText(text);
        const orig = btn.textContent;
        btn.textContent = 'Copiado!';
        setTimeout(() => { btn.textContent = orig; }, 1600);
      } catch {
        btn.textContent = 'Erro ao copiar';
      }
    }

    async function runVerify() {
      const btn = document.getElementById('btnVerify');
      const status = document.getElementById('actionStatus');
      btn.disabled = true;
      status.textContent = 'Consultando saude da rotina...';
      try {
        const res = await fetch('/verify/routine');
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        status.textContent = 'Verificacao concluida: status=' + data.status + ' | rotasAtivas=' + data.activeRoutesCount + ' | driftsAbertos=' + data.unresolvedDriftsCount;
        await refreshAll();
      } catch (err) {
        status.textContent = 'Falha na verificacao: ' + err.message;
      } finally {
        btn.disabled = false;
      }
    }

    refreshAll();
  </script>
</body>
</html>`;
}
