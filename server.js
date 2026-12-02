import fs from "node:fs/promises";
import path from "node:path";
import { BrazilRegion, CabinClass, ProgramCode } from "@prisma/client";
import Fastify from "fastify";
import { z, ZodError } from "zod";
import { env } from "../config/env.js";
import { prisma } from "../db/prisma.js";
import { detectAndQueueDeals } from "../services/deal-detector.js";
import { publishNextQueuedAlert } from "../services/publisher.js";
import { collectOfertaVoos, verifyAndHealRoutine } from "../services/routine-verifier.js";
import { runScheduledScanBatch } from "../services/scheduler.js";
import { archiveExpiredFareSnapshots } from "../services/snapshot-archiver.js";
import { getDashboardSummary, getPaginatedSnapshots, renderDashboardHtml, } from "./dashboard.js";
import { authorizeAdminRequest, extractClientIp, SlidingWindowRateLimiter, } from "./security.js";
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
const PUBLIC_GET_PATHS = new Set([
    "/",
    "/health",
    "/programs",
    "/routes",
    "/deals",
    "/oferta-voos",
    "/verify/routine",
    "/dashboard/summary",
    "/dashboard/snapshots",
    "/archive/snapshots",
]);
function isPublicReadPath(urlPath) {
    const clean = urlPath.split("?")[0] ?? "/";
    if (PUBLIC_GET_PATHS.has(clean))
        return true;
    if (clean.startsWith("/history/"))
        return true;
    if (clean.startsWith("/assets/destinations/"))
        return true;
    return false;
}
export function buildServer() {
    const app = Fastify({ logger: true, bodyLimit: 262_144 });
    const rateLimiter = new SlidingWindowRateLimiter();
    app.addHook("onRequest", async (request, reply) => {
        const cleanPath = (request.url.split("?")[0] ?? "/").trim();
        const isAdmin = authorizeAdminRequest(request.headers, request.raw.socket?.remoteAddress, env.RADAR_ADMIN_TOKEN);
        if (!isAdmin) {
            const clientIp = extractClientIp(request.headers, request.raw.socket?.remoteAddress);
            const isLightweightAsset = cleanPath === "/" ||
                cleanPath === "/health" ||
                cleanPath.startsWith("/assets/");
            const limit = isLightweightAsset ? 120 : 60;
            const rl = rateLimiter.check(`${isLightweightAsset ? "ui" : "api"}:${clientIp}`, limit, 60_000);
            reply.header("X-RateLimit-Limit", String(limit));
            reply.header("X-RateLimit-Remaining", String(rl.remaining));
            if (!rl.allowed) {
                return reply
                    .header("Retry-After", String(rl.retryAfterSec))
                    .code(429)
                    .send({
                    error: "Limite de requisicoes atingido. Aguarde alguns segundos e tente novamente.",
                });
            }
        }
        const isReadMethod = request.method === "GET" || request.method === "HEAD";
        if (!isReadMethod || !isPublicReadPath(cleanPath)) {
            if (!isAdmin) {
                return reply.code(401).send({
                    error: "Acesso restrito. Esta rota exige autenticacao administrativa.",
                });
            }
        }
    });
    app.addHook("onSend", async (_request, reply, payload) => {
        reply.header("X-Content-Type-Options", "nosniff");
        reply.header("X-Frame-Options", "DENY");
        reply.header("Referrer-Policy", "strict-origin-when-cross-origin");
        reply.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
        return payload;
    });
    app.setErrorHandler((err, _request, reply) => {
        if (err instanceof ZodError) {
            return reply.code(400).send({ error: "Parametros invalidos na requisicao." });
        }
        app.log.error(err);
        return reply.code(500).send({ error: "Erro interno ao processar requisicao." });
    });
    app.get("/", async (_request, reply) => {
        return reply.type("text/html; charset=utf-8").send(renderDashboardHtml());
    });
    app.get("/dashboard/summary", async () => {
        return getDashboardSummary();
    });
    app.get("/dashboard/snapshots", async (request) => {
        const query = (request.query ?? {});
        return getPaginatedSnapshots({
            region: query.region,
            page: query.page ? Number(query.page) : 1,
            pageSize: Math.min(50, Math.max(5, query.pageSize ? Number(query.pageSize) : 20)),
        });
    });
    app.get("/assets/destinations/:filename", async (request, reply) => {
        const { filename } = request.params;
        if (!/^[A-Za-z0-9_-]{2,16}\.(png|jpe?g|webp)$/i.test(filename)) {
            return reply.code(400).send({ error: "Nome de imagem invalido" });
        }
        const filePath = path.resolve(process.cwd(), "public", "destinations", filename);
        try {
            const content = await fs.readFile(filePath);
            const ext = path.extname(filename).toLowerCase();
            const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
            return reply
                .header("Cache-Control", "public, max-age=86400")
                .type(mime)
                .send(content);
        }
        catch {
            return reply.code(404).send({ error: "Imagem nao encontrada" });
        }
    });
    app.get("/health", async () => {
        await prisma.$queryRaw `SELECT 1`;
        return { ok: true, service: "radar-milhas", timestamp: new Date().toISOString() };
    });
    app.get("/programs", async () => {
        return prisma.programConfig.findMany({
            where: { program: { not: "ECONOMILHA" } },
            select: {
                program: true,
                displayName: true,
                airlineName: true,
                milheiroBrl: true,
                enabled: true,
                requiresAuth: true,
                failureCount: true,
                circuitOpenUntil: true,
                lastSuccessAt: true,
            },
            orderBy: { program: "asc" },
        });
    });
    app.patch("/programs/:program", async (request, reply) => {
        const { program } = request.params;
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
    app.get("/routes", async (request, reply) => {
        const query = (request.query ?? {});
        if (query.region && !Object.values(BrazilRegion).includes(query.region)) {
            return reply.code(400).send({ error: "Regiao invalida" });
        }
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
    app.get("/history/:routeId", async (request, reply) => {
        const { routeId } = request.params;
        if (!/^[a-z0-9_-]{4,40}$/i.test(routeId)) {
            return reply.code(400).send({ error: "Identificador de rota invalido" });
        }
        const query = (request.query ?? {});
        if (query.program && !Object.values(ProgramCode).includes(query.program)) {
            return reply.code(400).send({ error: "Programa invalido" });
        }
        const take = Math.min(200, Math.max(1, Number(query.limit) || 100));
        const baseWhere = {
            routeId,
            ...(query.program ? { program: query.program } : {}),
        };
        const selectFields = {
            id: true,
            routeId: true,
            program: true,
            airline: true,
            cabin: true,
            direction: true,
            travelDate: true,
            miles: true,
            taxesBrl: true,
            stops: true,
            seatsAvailable: true,
            flightCode: true,
            sourceMode: true,
            scrapedAt: true,
        };
        const activeRows = await prisma.fareSnapshot.findMany({
            where: baseWhere,
            select: selectFields,
            orderBy: [{ travelDate: "asc" }, { scrapedAt: "desc" }],
            take,
        });
        if (query.includeArchived !== "true") {
            return activeRows;
        }
        const archivedRows = await prisma.archivedFareSnapshot.findMany({
            where: baseWhere,
            select: {
                ...selectFields,
                originalSnapshotId: true,
                archivedAt: true,
            },
            orderBy: [{ travelDate: "desc" }, { scrapedAt: "desc" }],
            take,
        });
        return [
            ...activeRows.map((row) => ({ ...row, archived: false, archivedAt: null })),
            ...archivedRows.map((row) => ({ ...row, archived: true })),
        ]
            .sort((a, b) => {
            const dtDiff = a.travelDate.getTime() - b.travelDate.getTime();
            if (dtDiff !== 0)
                return dtDiff;
            return b.scrapedAt.getTime() - a.scrapedAt.getTime();
        })
            .slice(0, take);
    });
    app.get("/archive/snapshots", async (request, reply) => {
        const query = (request.query ?? {});
        if (query.routeId && !/^[a-z0-9_-]{4,40}$/i.test(query.routeId)) {
            return reply.code(400).send({ error: "Identificador de rota invalido" });
        }
        if (query.program && !Object.values(ProgramCode).includes(query.program)) {
            return reply.code(400).send({ error: "Programa invalido" });
        }
        const pageSize = Math.min(50, Math.max(5, Number(query.pageSize) || 20));
        const requestedPage = Math.max(1, Number(query.page) || 1);
        const where = {
            ...(query.routeId ? { routeId: query.routeId } : {}),
            ...(query.program ? { program: query.program } : {}),
        };
        const total = await prisma.archivedFareSnapshot.count({ where });
        const totalPages = Math.max(1, Math.ceil(total / pageSize));
        const page = Math.min(requestedPage, totalPages);
        const items = await prisma.archivedFareSnapshot.findMany({
            where,
            include: {
                route: {
                    select: {
                        originIata: true,
                        originCity: true,
                        destinationIata: true,
                        destinationCity: true,
                        region: true,
                    },
                },
            },
            orderBy: [{ travelDate: "desc" }, { scrapedAt: "desc" }],
            skip: (page - 1) * pageSize,
            take: pageSize,
        });
        return {
            ok: true,
            page,
            pageSize,
            total,
            totalPages,
            items,
        };
    });
    app.post("/archive/expired", async (request) => {
        const body = (request.body ?? {});
        return archiveExpiredFareSnapshots(body);
    });
    app.get("/deals", async (request, reply) => {
        const query = (request.query ?? {});
        const allowedStatuses = new Set(["QUEUED", "SENT", "SKIPPED_COOLDOWN", "FAILED"]);
        if (query.status && !allowedStatuses.has(query.status)) {
            return reply.code(400).send({ error: "Status invalido" });
        }
        const take = Math.min(50, Math.max(1, Number(query.limit) || 30));
        return prisma.dealAlert.findMany({
            where: query.status
                ? { status: query.status }
                : undefined,
            include: { route: true },
            orderBy: { createdAt: "desc" },
            take,
        });
    });
    app.post("/deals/:id/mark-sent", async (request) => {
        const { id } = request.params;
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
    app.get("/oferta-voos", async (request, reply) => {
        const query = (request.query ?? {});
        const take = Math.min(100, Math.max(1, Number(query.limit) || 50));
        const requestedProgram = query.program?.toUpperCase();
        if (requestedProgram &&
            requestedProgram !== "ALL" &&
            !Object.values(ProgramCode).includes(requestedProgram)) {
            return reply.code(400).send({ error: "Programa invalido" });
        }
        const programFilter = requestedProgram === "ALL"
            ? {}
            : { program: requestedProgram ?? "LATAM_PASS" };
        const routeFilter = query.origin || query.destination
            ? {
                route: {
                    ...(query.origin ? { originIata: query.origin.toUpperCase() } : {}),
                    ...(query.destination ? { destinationIata: query.destination.toUpperCase() } : {}),
                },
            }
            : {};
        const [snapshots, deals, activeRoutesCount] = await Promise.all([
            prisma.fareSnapshot.findMany({
                where: { ...programFilter, ...routeFilter },
                select: {
                    id: true,
                    routeId: true,
                    program: true,
                    airline: true,
                    cabin: true,
                    direction: true,
                    travelDate: true,
                    miles: true,
                    taxesBrl: true,
                    stops: true,
                    seatsAvailable: true,
                    flightCode: true,
                    sourceMode: true,
                    scrapedAt: true,
                    route: {
                        select: {
                            id: true,
                            originIata: true,
                            originCity: true,
                            destinationIata: true,
                            destinationCity: true,
                            region: true,
                            cabin: true,
                        },
                    },
                },
                orderBy: { scrapedAt: "desc" },
                take,
            }),
            prisma.dealAlert.findMany({
                where: programFilter,
                include: { route: true },
                orderBy: { createdAt: "desc" },
                take: 25,
            }),
            prisma.monitoredRoute.count({ where: { active: true } }),
        ]);
        return {
            ok: true,
            program: requestedProgram ?? "LATAM_PASS",
            snapshotsCount: snapshots.length,
            dealsCount: deals.length,
            activeRoutesCount,
            snapshots,
            deals,
        };
    });
    app.post("/oferta-voos/collect", async (request) => {
        const body = (request.body ?? {});
        return collectOfertaVoos(body);
    });
    app.get("/verify/routine", async (request, reply) => {
        const query = (request.query ?? {});
        const isAdmin = authorizeAdminRequest(request.headers, request.raw.socket?.remoteAddress, env.RADAR_ADMIN_TOKEN);
        if (query.live === "true" && !isAdmin) {
            return reply.code(401).send({
                error: "Execucao ao vivo requer autenticacao administrativa.",
            });
        }
        return verifyAndHealRoutine({
            live: isAdmin && query.live === "true",
            program: query.program,
            readOnly: !isAdmin,
        });
    });
    app.post("/verify/routine", async (request) => {
        const body = (request.body ?? {});
        return verifyAndHealRoutine({
            live: Boolean(body.live),
            program: body.program,
            readOnly: false,
        });
    });
    app.post("/scans/run", async (request) => {
        const body = (request.body ?? {});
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
//# sourceMappingURL=server.js.map