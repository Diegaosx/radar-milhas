import { buildServer } from "./api/server.js";
import { env } from "./config/env.js";
import { disconnectPrisma } from "./db/prisma.js";
import { detectAndQueueDeals } from "./services/deal-detector.js";
import { publishNextQueuedAlert } from "./services/publisher.js";
import { verifyAndHealRoutine } from "./services/routine-verifier.js";
import { runScheduledScanBatch } from "./services/scheduler.js";

async function main() {
  const server = buildServer();

  await server.listen({ port: env.PORT, host: env.HOST });
  server.log.info(`Radar Milhas online em http://${env.HOST}:${env.PORT}`);

  const scanTimer = env.ENABLE_HEADLESS_SCANNER
    ? setInterval(() => {
        runScheduledScanBatch({ routeLimit: 5, includeFallbackOnFailure: false }).catch((err) => {
          server.log.error(err, "Falha no ciclo agendado de coleta");
        });
      }, env.SCAN_INTERVAL_MINUTES * 60_000)
    : null;

  const verifyTimer = setInterval(() => {
    verifyAndHealRoutine({ live: false }).catch((err) => {
      server.log.error(err, "Falha na rotina de verificacao e auto-cura");
    });
  }, env.VERIFY_INTERVAL_MINUTES * 60_000);

  const detectTimer = setInterval(() => {
    detectAndQueueDeals().catch((err) => {
      server.log.error(err, "Falha no detector de oportunidades");
    });
  }, env.DETECT_INTERVAL_MINUTES * 60_000);

  const publishTimer = setInterval(() => {
    publishNextQueuedAlert().catch((err) => {
      server.log.error(err, "Falha no publicador de alertas");
    });
  }, env.PUBLISH_INTERVAL_SECONDS * 1000);

  const shutdown = async () => {
    if (scanTimer) clearInterval(scanTimer);
    clearInterval(verifyTimer);
    clearInterval(detectTimer);
    clearInterval(publishTimer);
    await server.close();
    await disconnectPrisma();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch(async (err) => {
  console.error("Erro fatal ao iniciar radar-milhas:", err);
  await disconnectPrisma();
  process.exit(1);
});
