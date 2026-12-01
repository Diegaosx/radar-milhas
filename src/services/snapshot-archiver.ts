import { Prisma } from "@prisma/client";
import { prisma } from "../db/prisma.js";

export interface ArchiveExpiredResult {
  archivedCount: number;
  cutoffDate: string;
}

/**
 * Moves FareSnapshot rows whose travelDate is strictly before today (UTC date)
 * into ArchivedFareSnapshot inside a transaction so historical price data is
 * never lost while keeping the active snapshot table lean.
 */
export async function archiveExpiredFareSnapshots(options?: {
  todayIso?: string;
  batchSize?: number;
}): Promise<ArchiveExpiredResult> {
  const cutoffDate = options?.todayIso ?? new Date().toISOString().slice(0, 10);
  const cutoffDt = new Date(`${cutoffDate}T00:00:00.000Z`);
  const batchSize = Math.min(5000, Math.max(50, options?.batchSize ?? 1000));

  let archivedCount = 0;

  while (true) {
    const expired = await prisma.fareSnapshot.findMany({
      where: { travelDate: { lt: cutoffDt } },
      take: batchSize,
      orderBy: { travelDate: "asc" },
    });

    if (expired.length === 0) break;

    const ids = expired.map((row) => row.id);
    await prisma.$transaction(async (tx) => {
      await tx.archivedFareSnapshot.createMany({
        data: expired.map((row) => ({
          originalSnapshotId: row.id,
          routeId: row.routeId,
          program: row.program,
          airline: row.airline,
          cabin: row.cabin,
          direction: row.direction,
          travelDate: row.travelDate,
          miles: row.miles,
          taxesBrl: row.taxesBrl,
          stops: row.stops,
          seatsAvailable: row.seatsAvailable,
          flightCode: row.flightCode,
          sourceMode: row.sourceMode,
          rawPayload:
            row.rawPayload === null || row.rawPayload === undefined
              ? Prisma.JsonNull
              : (row.rawPayload as Prisma.InputJsonValue),
          scrapedAt: row.scrapedAt,
        })),
        skipDuplicates: true,
      });

      await tx.fareSnapshot.deleteMany({
        where: { id: { in: ids } },
      });
    });

    archivedCount += expired.length;
    if (expired.length < batchSize) break;
  }

  return { archivedCount, cutoffDate };
}
