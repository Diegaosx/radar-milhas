import fs from "node:fs/promises";
import path from "node:path";
import { BrazilRegion, CabinClass, ProgramCode } from "@prisma/client";
import Fastify from "fastify";
import { z } from "zod";
import { prisma } from "../db/prisma.js";
import { detectAndQueueDeals } from "../services/deal-detector.js";
import { publishNextQueuedAlert } from "../services/publisher.js";
import { collectOfertaVoos, verifyAndHealRoutine } from "../services/routine-verifier.js";
import { runScheduledScanBatch } from "../services/scheduler.js";
import {
  getDashboardSummary,
  getPaginatedSnapshots,
  renderDashboardHtml,
} from "./dashboard.js";

const createRouteSchema = z.object({
  originIata: z.string().length(3).transform((s) => s.toUpperCase()),
  originCity: z.string().min(2),
  destinationIata: z.string().length(3).transform((s) => s.toUpperCase()),
  destinationCity: z.string().min(2),
  destinationCountryFlag: z.string().default("🇧🇷"),
  region: z.nativeEnum(BrazilRegion),
  cabin: z.nativeEnum(CabinClass).default("ECONOMICA"),
  imageUrl: z.string().url().optional(),
  priority: z.number().int().min(1).max(3).default(2),
  scanIntervalHours: z.number().int().min(1).max(48).default(4),
  maxTargetOutboundMiles: z.number().int().positive().optional(),
  maxTargetInboundMiles: z.number().int().positive().optional(),
  minDiscountPct: z.number().int().min(0).max(95).default(15),
});

const patchProgramSchema = z.object({
  milheiroBrl: z.number().positive().optional(),
  enabled: z.boolean().optional(),
  resetCircuit: z.boolean().optional(),
});

export function buildServer() {
  const app = Fastify({ logger: true });

  app.get("/", async (_request, reply) => {
    return reply.type("text/html; charset=utf-8").send(renderDashboardHtml());
  });

  app.get("/dashboard/summary", async () => {
    return getDashboardSummary();
  });

  app.get("/dashboard/snapshots", async (request) => {
    const query = (request.query ?? {}) as {
      region?: string;
      page?: string;
      pageSize?: string;
    };
    return getPaginatedSnapshots({
      region: query.region,
      page: query.page ? Number(query.page) : 1,
      pageSize: query.pageSize ? Number(query.pageSize) : 20,
    });
  });

  app.get("/assets/destinations/:filename", async (request, reply) => {
    const { filename } = request.params as { filename: string };
    if (!/^[A-Za-z0-9_-]{2,16}\.(png|jpe?g|webp)$/i.test(filename)) {
      return reply.code(400).send({ error: "Nome de imagem invalido" });
    }
    const filePath = path.resolve(process.cwd(), "public", "destinations", filename);
    try {
      const content = await fs.readFile(filePath);
      const ext = path.extname(filename).toLowerCase();
      const mime =
        ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
      return reply
        .header("Cache-Control", "public, max-age=86400")
        .type(mime)
        .send(content);
    } catch {
      return reply.code(404).send({ error: "Imagem nao encontrada" });
    }
  });

  app.get("/health", async () => {
    await prisma.$queryRaw`SELECT 1`;
    return { ok: true, service: "radar-milhas", timestamp: new Date().toISOString() };
  });

  app.get("/programs", async () => {
    return prisma.programConfig.findMany({
      where: { program: { not: "ECONOMILHA" } },
      orderBy: { program: "asc" },
    });
  });

  app.patch("/programs/:program", async (request, reply) => {
    const { program } = request.params as { program: ProgramCode };
    if (!Object.values(ProgramCode).includes(program)) {
      return reply.code(400).send({ error: "Programa invalido" });
    }
    const body = patchProgramSchema.parse(request.body);
    return prisma.programConfig.update({
      where: { program },
      data: {
        ...(body.milheiroBrl !== undefined ? { milheiroBrl: body.milheiroBrl } : {}),
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        ...(body.resetCircuit
          ? { circuitOpenUntil: null, failureCount: 0, lastError: null }
          : {}),
      },
    });
  });

  app.get("/routes", async (request) => {
    const query = request.query as { region?: BrazilRegion; active?: string };
    return prisma.monitoredRoute.findMany({
      where: {
        ...(query.region ? { region: query.region } : {}),
        ...(query.active !== undefined ? { active: query.active === "true" } : {}),
      },
      orderBy: [{ priority: "asc" }, { region: "asc" }, { destinationCity: "asc" }],
    });
  });

  app.post("/routes", async (request, reply) => {
    const data = createRouteSchema.parse(request.body);
    const created = await prisma.monitoredRoute.upsert({
      where: {
        originIata_destinationIata_cabin: {
          originIata: data.originIata,
          destinationIata: data.destinationIata,
          cabin: data.cabin,
        },
      },
      create: data,
      update: data,
    });
    return reply.code(201).send(created);
  });

  app.get("/history/:routeId", async (request) => {
    const { routeId } = request.params as { routeId: string };
    const { program } = request.query as { program?: ProgramCode };
    return prisma.fareSnapshot.findMany({
      where: {
        routeId,
        ...(program ? { program } : {}),
      },
      orderBy: [{ travelDate: "asc" }, { scrapedAt: "desc" }],
      take: 500,
    });
  });

  app.get("/deals", async (request) => {
    const { status } = request.query as { status?: "QUEUED" | "SENT" | "SKIPPED_COOLDOWN" | "FAILED" };
    return prisma.dealAlert.findMany({
      where: status ? { status } : undefined,
      include: { route: true },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
  });

  app.post("/deals/:id/mark-sent", async (request) => {
    const { id } = request.params as { id: string };
    return prisma.dealAlert.update({
      where: { id },
      data: { status: "SENT", sentAt: new Date() },
    });
  });

  app.get("/playbooks", async () => {
    return prisma.playbookState.findMany({ orderBy: { program: "asc" } });
  });

  app.get("/drift-events", async () => {
    return prisma.selectorDriftEvent.findMany({
      orderBy: { createdAt: "desc" },
      take: 100,
    });
  });

  app.get("/oferta-voos", async () => {
    const [snapshots, deals, routes] = await Promise.all([
      prisma.fareSnapshot.findMany({
        where: { program: "LATAM_PASS" },
        include: { route: true },
        orderBy: { scrapedAt: "desc" },
        take: 100,
      }),
      prisma.dealAlert.findMany({
        where: { program: "LATAM_PASS" },
        include: { route: true },
        orderBy: { createdAt: "desc" },
        take: 30,
      }),
      prisma.monitoredRoute.findMany({
        where: { active: true },
        orderBy: [{ priority: "asc" }, { lastScannedAt: "asc" }],
      }),
    ]);

    return {
      ok: true,
      program: "LATAM_PASS",
      snapshotsCount: snapshots.length,
      dealsCount: deals.length,
      activeRoutesCount: routes.length,
      snapshots,
      deals,
    };
  });

  app.post("/oferta-voos/collect", async (request) => {
    const body = (request.body ?? {}) as {
      originIata?: string;
      destinationIata?: string;
      outboundDate?: string;
      inboundDate?: string;
      cabin?: CabinClass;
      candidates?: Array<{
        miles: number;
        taxesBrl?: number | null;
        direction?: "OUTBOUND" | "INBOUND";
        travelDate?: string;
        stops?: number | null;
        seatsAvailable?: number | null;
        flightCode?: string | null;
        airline?: string;
      }>;
    };
    return collectOfertaVoos(body);
  });

  app.get("/verify/routine", async (request) => {
    const query = (request.query ?? {}) as { live?: string; program?: ProgramCode };
    return verifyAndHealRoutine({
      live: query.live === "true",
      program: query.program,
    });
  });

  app.post("/verify/routine", async (request) => {
    const body = (request.body ?? {}) as { live?: boolean; program?: ProgramCode };
    return verifyAndHealRoutine({
      live: Boolean(body.live),
      program: body.program,
    });
  });

  app.post("/scans/run", async (request) => {
    const body = (request.body ?? {}) as {
      routeLimit?: number;
      programs?: ProgramCode[];
      includeFallbackOnFailure?: boolean;
    };
    const scanSummary = await runScheduledScanBatch(body);
    const detectSummary = await detectAndQueueDeals();
    return { scanSummary, detectSummary };
  });

  app.post("/deals/detect", async () => {
    return detectAndQueueDeals();
  });

  app.post("/deals/publish-next", async () => {
    return publishNextQueuedAlert();
  });

  return app;
}
