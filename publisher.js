import { env } from "../config/env.js";
import { prisma } from "../db/prisma.js";
export async function publishNextQueuedAlert() {
    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);
    const sentToday = await prisma.dealAlert.count({
        where: {
            status: "SENT",
            sentAt: { gte: startOfDay },
        },
    });
    if (sentToday >= env.MAX_DAILY_ALERTS) {
        return { action: "skipped_limit" };
    }
    const nextAlert = await prisma.dealAlert.findFirst({
        where: {
            status: "QUEUED",
            OR: [{ scheduledFor: null }, { scheduledFor: { lte: new Date() } }],
        },
        include: { route: true },
        orderBy: [{ discountPctVsAvg: "desc" }, { createdAt: "asc" }],
    });
    if (!nextAlert) {
        return { action: "empty" };
    }
    if (!env.WHATSAPP_WEBHOOK_URL) {
        // Keep queued so external centraldevoos consumer or API endpoint can pull and mark SENT
        return { action: "no_webhook", alertId: nextAlert.id };
    }
    try {
        const res = await fetch(env.WHATSAPP_WEBHOOK_URL, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                ...(env.WHATSAPP_WEBHOOK_TOKEN
                    ? { Authorization: `Bearer ${env.WHATSAPP_WEBHOOK_TOKEN}` }
                    : {}),
            },
            body: JSON.stringify({
                alertId: nextAlert.id,
                program: nextAlert.program,
                airline: nextAlert.airline,
                region: nextAlert.route.region,
                originIata: nextAlert.route.originIata,
                destinationIata: nextAlert.route.destinationIata,
                imageUrl: nextAlert.route.imageUrl,
                message: nextAlert.formattedMessage,
            }),
        });
        if (!res.ok) {
            throw new Error(`Webhook HTTP ${res.status}`);
        }
        await prisma.dealAlert.update({
            where: { id: nextAlert.id },
            data: { status: "SENT", sentAt: new Date(), errorMessage: null },
        });
        return { action: "sent", alertId: nextAlert.id };
    }
    catch (err) {
        await prisma.dealAlert.update({
            where: { id: nextAlert.id },
            data: {
                status: "FAILED",
                errorMessage: err instanceof Error ? err.message : String(err),
            },
        });
        return { action: "empty", alertId: nextAlert.id };
    }
}
//# sourceMappingURL=publisher.js.map