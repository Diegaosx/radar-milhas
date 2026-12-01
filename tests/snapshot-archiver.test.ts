import { describe, expect, it, vi } from "vitest";

const { mockTxCreateMany, mockTxDeleteMany, mockFindMany } = vi.hoisted(() => ({
  mockTxCreateMany: vi.fn(),
  mockTxDeleteMany: vi.fn(),
  mockFindMany: vi.fn(),
}));

vi.mock("../src/db/prisma.js", () => ({
  prisma: {
    fareSnapshot: {
      findMany: mockFindMany,
    },
    $transaction: async (cb: (tx: unknown) => Promise<void>) =>
      cb({
        archivedFareSnapshot: { createMany: mockTxCreateMany },
        fareSnapshot: { deleteMany: mockTxDeleteMany },
      }),
  },
}));

import { archiveExpiredFareSnapshots } from "../src/services/snapshot-archiver.js";

describe("snapshot-archiver", () => {
  it("moves only snapshots strictly older than today into ArchivedFareSnapshot inside a transaction", async () => {
    const pastRow = {
      id: "snap-past-1",
      routeId: "route-gru-ssa",
      program: "SMILES",
      airline: "GOL",
      cabin: "ECONOMICA",
      direction: "OUTBOUND",
      travelDate: new Date("2026-11-30T00:00:00.000Z"),
      miles: 15900,
      taxesBrl: null,
      stops: 0,
      seatsAvailable: null,
      flightCode: "GRU-SSA 10:05",
      sourceMode: "OFFICIAL_DOM",
      rawPayload: null,
      scrapedAt: new Date("2026-11-20T12:00:00.000Z"),
    };

    mockFindMany.mockResolvedValueOnce([pastRow]);

    const res = await archiveExpiredFareSnapshots({ todayIso: "2026-12-01", batchSize: 100 });

    expect(res).toEqual({ archivedCount: 1, cutoffDate: "2026-12-01" });
    expect(mockFindMany).toHaveBeenCalledWith({
      where: { travelDate: { lt: new Date("2026-12-01T00:00:00.000Z") } },
      take: 100,
      orderBy: { travelDate: "asc" },
    });
    expect(mockTxCreateMany).toHaveBeenCalledTimes(1);
    expect(mockTxCreateMany.mock.calls[0]?.[0]).toMatchObject({
      skipDuplicates: true,
      data: [{ originalSnapshotId: "snap-past-1", miles: 15900 }],
    });
    expect(mockTxDeleteMany).toHaveBeenCalledWith({
      where: { id: { in: ["snap-past-1"] } },
    });
  });

  it("does nothing when no travel dates have passed yet", async () => {
    mockFindMany.mockReset();
    mockTxCreateMany.mockReset();
    mockTxDeleteMany.mockReset();
    mockFindMany.mockResolvedValueOnce([]);

    const res = await archiveExpiredFareSnapshots({ todayIso: "2026-12-01" });
    expect(res).toEqual({ archivedCount: 0, cutoffDate: "2026-12-01" });
    expect(mockTxCreateMany).not.toHaveBeenCalled();
    expect(mockTxDeleteMany).not.toHaveBeenCalled();
  });
});
