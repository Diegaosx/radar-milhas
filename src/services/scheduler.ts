import type { ProgramCode } from "@prisma/client";
import type { ProgramScraperAdapter } from "../adapters/base-adapter.js";
import {
  EconomilhaAdapter,
  LatamPassAdapter,
  SmilesAdapter,
  TudoAzulAdapter,
} from "../adapters/program-adapters.js";
import { env } from "../config/env.js";
import { prisma } from "../db/prisma.js";
import { ScraperAdapterError } from "../types/domain.js";
import { addDaysIso } from "./date-ranges.js";

const ADAPTER_REGISTRY: Record<ProgramCode, ProgramScraperAdapter> = {
  SMILES: new SmilesAdapter(),
  TUDOAZUL: new TudoAzulAdapter(),
  LATAM_PASS: new LatamPassAdapter(),
  ECONOMILHA: new EconomilhaAdapter(),
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getSampleWindows(monthsAhead: number): Array<{ out: string; back: string }> {
  const baseDate = addDaysIso(new Date().toISOString().slice(0, 10), 14);
  const windows: Array<{ out: string; back: string }> = [];
  for (let m = 0; m < monthsAhead; m += 1) {
    const out = addDaysIso(baseDate, m * 30);
    const back = addDaysIso(out, 6);
    windows.push({ out, back });
  }
  return windows;
}

export async function runScheduledScanBatch(options?: {
  routeLimit?: number;
  programs?: ProgramCode[];
  includeFallbackOnFailure?: boolean;
}): Promise<{
  routesScanned: number;
  snapshotsSaved: number;
  errors: Array<{ routeId: string; program: ProgramCode; kind: string; message: string }>;
}> {
  const routeLimit = options?.routeLimit ?? 5;
  const now = new Date();

  const candidateRoutes = await prisma.monitoredRoute.findMany({
    where: { active: true },
    orderBy: [{ priority: "asc" }],
    take: Math.max(50, routeLimit * 5),
  });

  const dueRoutes = candidateRoutes
    .filter((r) => {
      if (!r.lastScannedAt) return true;
      const nextDue = new Date(r.lastScannedAt.getTime() + r.scanIntervalHours * 3_600_000);
      return nextDue <= now;
    })
    .sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return (a.lastScannedAt?.getTime() ?? 0) - (b.lastScannedAt?.getTime() ?? 0);
    })
    .slice(0, routeLimit);

  const enabledConfigs = await prisma.programConfig.findMany({
    where: {
      enabled: true,
      ...(options?.programs ? { program: { in: options.programs } } : {}),
    },
  });

  const windows = getSampleWindows(Math.min(env.HORIZON_MONTHS, 3));
  let snapshotsSaved = 0;
  const errors: Array<{ routeId: string; program: ProgramCode; kind: string; message: string }> = [];

  for (const route of dueRoutes) {
    for (const cfg of enabledConfigs) {
      if (cfg.program === "ECONOMILHA") continue;
      if (cfg.circuitOpenUntil && cfg.circuitOpenUntil > new Date()) {
        continue;
      }

      const adapter = ADAPTER_REGISTRY[cfg.program];
      let anySuccess = false;

      for (const win of windows) {
        try {
          const result = await adapter.scan({
            routeId: route.id,
            originIata: route.originIata,
            originCity: route.originCity,
            destinationIata: route.destinationIata,
            destinationCity: route.destinationCity,
            cabin: route.cabin,
            outboundDate: win.out,
            inboundDate: win.back,
            adults: 1,
          });

          if (result.candidates.length > 0) {
            await prisma.fareSnapshot.createMany({
              data: result.candidates.map((c) => ({
                routeId: route.id,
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
                rawPayload: (c.rawPayload as object) ?? undefined,
              })),
            });
            snapshotsSaved += result.candidates.length;
          }

          anySuccess = true;
          // Jitter between calendar sweeps to avoid WAF burst thresholds
          await sleep(1500 + Math.floor(Math.random() * 2000));
        } catch (err) {
          const kind = err instanceof ScraperAdapterError ? err.kind : "UNKNOWN";
          const msg = err instanceof Error ? err.message : String(err);
          errors.push({ routeId: route.id, program: cfg.program, kind, message: msg });

          const backoffMinutes =
            kind === "AUTH_REQUIRED" ? 720 : kind === "ANTI_BOT_GATE" ? 120 : 15;
          const nextFailureCount = cfg.failureCount + 1;
          const openCircuit =
            kind === "AUTH_REQUIRED" || kind === "ANTI_BOT_GATE" || nextFailureCount >= 3;

          await prisma.programConfig.update({
            where: { program: cfg.program },
            data: {
              failureCount: nextFailureCount,
              lastError: msg.slice(0, 500),
              ...(openCircuit
                ? { circuitOpenUntil: new Date(Date.now() + backoffMinutes * 60_000) }
                : {}),
            },
          });

          if (options?.includeFallbackOnFailure) {
            try {
              const fb = await ADAPTER_REGISTRY.ECONOMILHA.scan({
                routeId: route.id,
                originIata: route.originIata,
                originCity: route.originCity,
                destinationIata: route.destinationIata,
                destinationCity: route.destinationCity,
                cabin: route.cabin,
                outboundDate: win.out,
                inboundDate: win.back,
                adults: 1,
              });
              if (fb.candidates.length > 0) {
                await prisma.fareSnapshot.createMany({
                  data: fb.candidates.map((c) => ({
                    routeId: route.id,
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
                snapshotsSaved += fb.candidates.length;
              }
            } catch {
              // Fallback failure should not mask primary error
            }
          }

          break;
        }
      }

      if (anySuccess) {
        await prisma.programConfig.update({
          where: { program: cfg.program },
          data: {
            failureCount: 0,
            circuitOpenUntil: null,
            lastSuccessAt: new Date(),
            lastError: null,
          },
        });
      }
    }

    await prisma.monitoredRoute.update({
      where: { id: route.id },
      data: { lastScannedAt: new Date() },
    });
  }

  return {
    routesScanned: dueRoutes.length,
    snapshotsSaved,
    errors,
  };
}
