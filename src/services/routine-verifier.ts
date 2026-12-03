import { type CabinClass, type LegDirection, ProgramCode } from "@prisma/client";
import type { ProgramScraperAdapter } from "../adapters/base-adapter.js";
import {
  EconomilhaAdapter,
  LatamPassAdapter,
  SmilesAdapter,
  TudoAzulAdapter,
} from "../adapters/program-adapters.js";
import { prisma } from "../db/prisma.js";
import { ScraperAdapterError, type FareCandidate } from "../types/domain.js";
import { env } from "../config/env.js";
import { addDaysIso } from "./date-ranges.js";
import { detectAndQueueDeals, summarizeRouteProgramOffer } from "./deal-detector.js";
import { archiveExpiredFareSnapshots } from "./snapshot-archiver.js";

export interface ProgramHealthInput {
  program: ProgramCode;
  enabled: boolean;
  failureCount: number;
  circuitOpenUntil: Date | null;
  lastSuccessAt: Date | null;
  lastError: string | null;
}

export interface RoutineHealthAssessment {
  status: "healthy" | "healed" | "degraded";
  staleRoutesCount: number;
  expiredCircuitsToReset: ProgramCode[];
  openCircuits: Array<{ program: ProgramCode; until: string; reason: string | null }>;
  unresolvedDriftsCount: number;
  needsLiveCheck: ProgramCode[];
}

export function assessRoutineHealth(params: {
  now: Date;
  programs: ProgramHealthInput[];
  staleRoutesCount: number;
  unresolvedDriftsCount: number;
}): RoutineHealthAssessment {
  const expiredCircuitsToReset: ProgramCode[] = [];
  const openCircuits: Array<{ program: ProgramCode; until: string; reason: string | null }> = [];
  const needsLiveCheck: ProgramCode[] = [];

  for (const p of params.programs) {
    if (!p.enabled || p.program === "ECONOMILHA") continue;

    if (p.circuitOpenUntil) {
      if (p.circuitOpenUntil <= params.now) {
        expiredCircuitsToReset.push(p.program);
        needsLiveCheck.push(p.program);
      } else {
        openCircuits.push({
          program: p.program,
          until: p.circuitOpenUntil.toISOString(),
          reason: p.lastError,
        });
      }
    } else if (p.failureCount > 0) {
      needsLiveCheck.push(p.program);
    }
  }

  let status: RoutineHealthAssessment["status"] = "healthy";
  if (openCircuits.length > 0 || params.unresolvedDriftsCount > 0) {
    status = "degraded";
  } else if (expiredCircuitsToReset.length > 0 || params.staleRoutesCount > 0) {
    status = "healed";
  }

  return {
    status,
    staleRoutesCount: params.staleRoutesCount,
    expiredCircuitsToReset,
    openCircuits,
    unresolvedDriftsCount: params.unresolvedDriftsCount,
    needsLiveCheck,
  };
}

const DEFAULT_AIRLINE_BY_PROGRAM: Record<ProgramCode, string> = {
  LATAM_PASS: "LATAM",
  SMILES: "GOL",
  TUDOAZUL: "Azul",
  ECONOMILHA: "EconoMilha",
};

export async function collectOfertaVoos(input?: {
  program?: ProgramCode;
  airline?: string;
  originIata?: string;
  destinationIata?: string;
  outboundDate?: string;
  inboundDate?: string;
  cabin?: CabinClass;
  candidates?: Array<{
    miles: number;
    taxesBrl?: number | null;
    direction?: LegDirection;
    travelDate?: string;
    stops?: number | null;
    seatsAvailable?: number | null;
    flightCode?: string | null;
    airline?: string;
    sourceMode?: string;
  }>;
}) {
  const program: ProgramCode =
    input?.program && Object.values(ProgramCode).includes(input.program)
      ? input.program
      : "LATAM_PASS";
  const defaultAirline = input?.airline ?? DEFAULT_AIRLINE_BY_PROGRAM[program];
  const cabin = input?.cabin ?? "ECONOMICA";
  const defaultOut = addDaysIso(new Date().toISOString().slice(0, 10), 21);
  const defaultIn = addDaysIso(defaultOut, 6);
  const outboundDate = input?.outboundDate ?? defaultOut;
  const inboundDate = input?.inboundDate ?? defaultIn;

  const targetRoute =
    input?.originIata && input?.destinationIata
      ? await prisma.monitoredRoute.upsert({
          where: {
            originIata_destinationIata_cabin: {
              originIata: input.originIata.toUpperCase(),
              destinationIata: input.destinationIata.toUpperCase(),
              cabin,
            },
          },
          create: {
            originIata: input.originIata.toUpperCase(),
            originCity: input.originIata.toUpperCase(),
            destinationIata: input.destinationIata.toUpperCase(),
            destinationCity: input.destinationIata.toUpperCase(),
            region: "NORDESTE",
            cabin,
          },
          update: {},
        })
      : await prisma.monitoredRoute.findFirst({
          where: { active: true, cabin },
          orderBy: [{ priority: "asc" }, { lastScannedAt: "asc" }],
        });

  if (!targetRoute) {
    return { ok: false, error: "Nenhuma rota monitorada encontrada no banco." };
  }

  let normalizedCandidates: FareCandidate[] = [];
  let healedPlaybook = false;
  let durationMs = 0;

  if (input?.candidates && input.candidates.length > 0) {
    normalizedCandidates = input.candidates
      .filter((c) => Number.isFinite(c.miles) && c.miles >= 100)
      .map((c) => ({
        program,
        airline: c.airline ?? defaultAirline,
        cabin,
        direction: c.direction ?? "OUTBOUND",
        travelDate: c.travelDate ?? outboundDate,
        miles: Math.round(c.miles),
        taxesBrl: c.taxesBrl ?? null,
        stops: c.stops ?? null,
        seatsAvailable: c.seatsAvailable ?? null,
        flightCode: c.flightCode ?? null,
        sourceMode: c.sourceMode ?? "OFFICIAL_DOM",
      }));
  } else {
    const adapters: Record<ProgramCode, ProgramScraperAdapter> = {
      LATAM_PASS: new LatamPassAdapter(),
      SMILES: new SmilesAdapter(),
      TUDOAZUL: new TudoAzulAdapter(),
      ECONOMILHA: new EconomilhaAdapter(),
    };
    try {
      const scanResult = await adapters[program].scan({
        routeId: targetRoute.id,
        originIata: targetRoute.originIata,
        originCity: targetRoute.originCity,
        destinationIata: targetRoute.destinationIata,
        destinationCity: targetRoute.destinationCity,
        cabin: targetRoute.cabin,
        outboundDate,
        inboundDate,
        adults: 1,
      });
      normalizedCandidates = scanResult.candidates;
      healedPlaybook = scanResult.healedPlaybook;
      durationMs = scanResult.durationMs;
    } catch (err) {
      const kind = err instanceof ScraperAdapterError ? err.kind : "UNKNOWN";
      const message = err instanceof Error ? err.message : String(err);
      await prisma.programConfig.updateMany({
        where: { program },
        data: { failureCount: { increment: 1 }, lastError: `${kind}: ${message}` },
      });
      return {
        ok: false,
        program,
        route: `${targetRoute.originIata}->${targetRoute.destinationIata}`,
        outboundDate,
        inboundDate,
        errorKind: kind,
        message,
        collectedCount: 0,
      };
    }
  }

  let insertedCount = 0;
  if (normalizedCandidates.length > 0) {
    const dedupSince = new Date(Date.now() - 6 * 3_600_000);
    const existingRecent = await prisma.fareSnapshot.findMany({
      where: {
        routeId: targetRoute.id,
        program,
        cabin,
        scrapedAt: { gte: dedupSince },
      },
      select: {
        direction: true,
        travelDate: true,
        miles: true,
        flightCode: true,
      },
    });
    const seen = new Set(
      existingRecent.map(
        (r) => `${r.direction}|${r.travelDate.toISOString().slice(0, 10)}|${r.miles}|${r.flightCode ?? ""}`,
      ),
    );

    const toInsert = normalizedCandidates.filter((c) => {
      const key = `${c.direction}|${c.travelDate}|${c.miles}|${c.flightCode ?? ""}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    if (toInsert.length > 0) {
      await prisma.fareSnapshot.createMany({
        data: toInsert.map((c) => ({
          routeId: targetRoute.id,
          program: c.program,
          airline: c.airline,
          cabin: c.cabin,
          direction: c.direction,
          travelDate: new Date(`${c.travelDate}T00:00:00.000Z`),
          miles: c.miles,
          taxesBrl: c.taxesBrl ?? null,
          stops: c.stops ?? null,
          seatsAvailable: c.seatsAvailable ?? null,
          flightCode: c.flightCode ?? null,
          sourceMode: c.sourceMode,
        })),
      });
      insertedCount = toInsert.length;
    }
  }

  await prisma.monitoredRoute.update({
    where: { id: targetRoute.id },
    data: { lastScannedAt: new Date() },
  });

  const progConfig = await prisma.programConfig.findUnique({ where: { program } });
  await prisma.programConfig.updateMany({
    where: { program },
    data: {
      failureCount: 0,
      circuitOpenUntil: null,
      lastSuccessAt: new Date(),
      lastError: null,
    },
  });

  const todayIso = new Date().toISOString().slice(0, 10);
  const lookbackDays = Math.max(env.HISTORY_LOOKBACK_DAYS, 365);
  const lookbackSince = new Date(Date.now() - lookbackDays * 86_400_000);
  const recentSnapshots = await prisma.fareSnapshot.findMany({
    where: {
      routeId: targetRoute.id,
      program,
      cabin,
      scrapedAt: { gte: lookbackSince },
      travelDate: { gte: new Date(`${todayIso}T00:00:00.000Z`) },
    },
    orderBy: { scrapedAt: "asc" },
  });

  const offerSummary = summarizeRouteProgramOffer({
    routeId: targetRoute.id,
    originIata: targetRoute.originIata,
    originCity: targetRoute.originCity,
    destinationIata: targetRoute.destinationIata,
    destinationCity: targetRoute.destinationCity,
    destinationCountryFlag: targetRoute.destinationCountryFlag,
    cabin,
    program,
    defaultAirline: progConfig?.airlineName ?? defaultAirline,
    milheiroBrl: progConfig ? Number(progConfig.milheiroBrl) : program === "LATAM_PASS" ? 29.5 : 18.0,
    snapshots: recentSnapshots.map((r) => ({
      direction: r.direction,
      travelDate: r.travelDate.toISOString().slice(0, 10),
      miles: r.miles,
      airline: r.airline,
      scrapedAt: r.scrapedAt,
      taxesBrl: r.taxesBrl !== null && r.taxesBrl !== undefined ? Number(r.taxesBrl) : null,
      flightCode: r.flightCode,
    })),
  });

  const detectSummary = await detectAndQueueDeals();
  return {
    ok: true,
    program,
    route: `${targetRoute.originIata}->${targetRoute.destinationIata}`,
    outboundDate,
    inboundDate,
    collectedCount: normalizedCandidates.length,
    insertedCount,
    healedPlaybook,
    durationMs,
    offerSummary: offerSummary
      ? {
          outboundMiles: offerSummary.outboundMiles,
          inboundMiles: offerSummary.inboundMiles,
          outboundDatesCount: offerSummary.outboundDatesCount,
          inboundDatesCount: offerSummary.inboundDatesCount,
          outboundDatesText: offerSummary.outboundDatesText,
          inboundDatesText: offerSummary.inboundDatesText,
          totalRoundBrl: offerSummary.totalRoundBrl,
          isRoundTripComplete: offerSummary.isRoundTripComplete,
        }
      : null,
    candidates: normalizedCandidates.slice(0, 15),
    detectSummary,
  };
}

export async function verifyAndHealRoutine(options?: {
  live?: boolean;
  program?: ProgramCode;
  readOnly?: boolean;
}) {
  const now = new Date();
  await prisma.$queryRaw`SELECT 1`;

  const repairsApplied: string[] = [];
  if (!options?.readOnly) {
    const archiveResult = await archiveExpiredFareSnapshots({ todayIso: now.toISOString().slice(0, 10) });
    if (archiveResult.archivedCount > 0) {
      repairsApplied.push(
        `${archiveResult.archivedCount} tarifa(s) de datas passadas movida(s) para o historico antigo`,
      );
    }
  }

  const [routes, programs, recentDrifts, playbooks, snapshotsLast24h, totalActiveSnapshotsCount, archivedSnapshotsCount] = await Promise.all([
    prisma.monitoredRoute.findMany({ where: { active: true } }),
    prisma.programConfig.findMany({ orderBy: { program: "asc" } }),
    prisma.selectorDriftEvent.findMany({
      where: {
        errorType: "SELECTOR_DRIFT",
        createdAt: { gte: new Date(now.getTime() - 24 * 3_600_000) },
      },
      orderBy: { createdAt: "desc" },
      take: 25,
    }),
    prisma.playbookState.findMany(),
    prisma.fareSnapshot.count({
      where: { scrapedAt: { gte: new Date(now.getTime() - 24 * 3_600_000) } },
    }),
    prisma.fareSnapshot.count(),
    prisma.archivedFareSnapshot.count(),
  ]);

  const staleRoutes = routes.filter((r) => {
    if (!r.lastScannedAt) return true;
    const dueMs = r.lastScannedAt.getTime() + r.scanIntervalHours * 2 * 3_600_000;
    return dueMs < now.getTime();
  });

  const playbookByProg = new Map(playbooks.map((p) => [p.program, p]));
  const unresolvedDrifts = recentDrifts.filter((d) => {
    if (d.autoHealed) return false;
    const pb = playbookByProg.get(d.program);
    return !(pb && pb.updatedAt > d.createdAt);
  });
  const assessment = assessRoutineHealth({
    now,
    programs: programs.map((p) => ({
      program: p.program,
      enabled: p.enabled,
      failureCount: p.failureCount,
      circuitOpenUntil: p.circuitOpenUntil,
      lastSuccessAt: p.lastSuccessAt,
      lastError: p.lastError,
    })),
    staleRoutesCount: staleRoutes.length,
    unresolvedDriftsCount: unresolvedDrifts.length,
  });

  // 1. Auto-reset expired circuit breakers so the scheduler resumes automatically
  if (!options?.readOnly) {
    for (const prog of assessment.expiredCircuitsToReset) {
      await prisma.programConfig.update({
        where: { program: prog },
        data: { circuitOpenUntil: null, failureCount: 0, lastError: null },
      });
      repairsApplied.push(`Circuit breaker expirado reaberto automaticamente para ${prog}`);
    }
  }

  // 2. Optional live canary probe (also invokes PlaybookRunner self-healing if DOM changed)
  const liveChecks: Array<{
    program: ProgramCode;
    ok: boolean;
    healedPlaybook?: boolean;
    candidates?: number;
    errorKind?: string;
    message?: string;
  }> = [];

  if (!options?.readOnly && options?.live && routes.length > 0) {
    const sampleRoute = routes[0];
    const out = addDaysIso(now.toISOString().slice(0, 10), 21);
    const back = addDaysIso(out, 6);

    const adapters = {
      SMILES: new SmilesAdapter(),
      TUDOAZUL: new TudoAzulAdapter(),
      LATAM_PASS: new LatamPassAdapter(),
      ECONOMILHA: new EconomilhaAdapter(),
    };

    const targets: ProgramCode[] = options.program
      ? [options.program]
      : ["LATAM_PASS", "SMILES", "TUDOAZUL"];

    for (const prog of targets) {
      try {
        const res = await adapters[prog].scan({
          routeId: sampleRoute.id,
          originIata: sampleRoute.originIata,
          originCity: sampleRoute.originCity,
          destinationIata: sampleRoute.destinationIata,
          destinationCity: sampleRoute.destinationCity,
          cabin: sampleRoute.cabin,
          outboundDate: out,
          inboundDate: back,
          adults: 1,
        });

        if (res.healedPlaybook) {
          repairsApplied.push(`Playbook de ${prog} auto-corrigido via self-healing DOM`);
        }
        await prisma.programConfig.updateMany({
          where: { program: prog },
          data: { failureCount: 0, circuitOpenUntil: null, lastSuccessAt: new Date(), lastError: null },
        });
        liveChecks.push({
          program: prog,
          ok: true,
          healedPlaybook: res.healedPlaybook,
          candidates: res.candidates.length,
        });
      } catch (err) {
        const kind = err instanceof ScraperAdapterError ? err.kind : "UNKNOWN";
        const msg = err instanceof Error ? err.message : String(err);
        liveChecks.push({ program: prog, ok: false, errorKind: kind, message: msg });
      }
    }
  }

  // 3. Re-run deal detector only in mutable mode (avoid DB writes on public GET)
  const detectSummary = options?.readOnly
    ? { evaluated: 0, queued: 0, skippedCooldown: 0 }
    : await detectAndQueueDeals();

  const liveFailures = liveChecks.filter((c) => !c.ok);
  const finalStatus =
    liveFailures.length > 0 || assessment.openCircuits.length > 0
      ? "degraded"
      : repairsApplied.length > 0
        ? "healed"
        : assessment.status;

  return {
    ok: finalStatus !== "degraded",
    status: finalStatus,
    checkedAt: now.toISOString(),
    dbOk: true,
    activeRoutesCount: routes.length,
    staleRoutesCount: staleRoutes.length,
    snapshotsLast24h,
    totalActiveSnapshotsCount,
    archivedSnapshotsCount,
    unresolvedDriftsCount: unresolvedDrifts.length,
    repairsApplied,
    openCircuits: assessment.openCircuits,
    liveChecks,
    detectSummary,
  };
}
