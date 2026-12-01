import "dotenv/config";
import { disconnectPrisma } from "../db/prisma.js";
import { runScheduledScanBatch } from "../services/scheduler.js";

async function run() {
  const result = await runScheduledScanBatch({
    routeLimit: 5,
    includeFallbackOnFailure: true,
  });
  console.log(JSON.stringify(result, null, 2));
}

run()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(disconnectPrisma);
