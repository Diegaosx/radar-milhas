import "dotenv/config";
import { disconnectPrisma } from "../db/prisma.js";
import { detectAndQueueDeals } from "../services/deal-detector.js";

async function run() {
  const result = await detectAndQueueDeals();
  console.log(JSON.stringify(result, null, 2));
}

run()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(disconnectPrisma);
