import { describe, expect, it } from "vitest";
import { assessRoutineHealth } from "../src/services/routine-verifier.js";

describe("routine-verifier health assessment", () => {
  it("flags expired circuit breakers for auto-reset as healed", () => {
    const now = new Date("2026-12-01T15:00:00Z");
    const past = new Date("2026-12-01T14:00:00Z");

    const res = assessRoutineHealth({
      now,
      staleRoutesCount: 0,
      unresolvedDriftsCount: 0,
      programs: [
        {
          program: "LATAM_PASS",
          enabled: true,
          failureCount: 3,
          circuitOpenUntil: past,
          lastSuccessAt: null,
          lastError: "TRANSIENT_TIMEOUT",
        },
        {
          program: "SMILES",
          enabled: true,
          failureCount: 0,
          circuitOpenUntil: null,
          lastSuccessAt: now,
          lastError: null,
        },
      ],
    });

    expect(res.status).toBe("healed");
    expect(res.expiredCircuitsToReset).toEqual(["LATAM_PASS"]);
    expect(res.openCircuits).toEqual([]);
  });

  it("reports degraded when an active circuit breaker or drift remains open", () => {
    const now = new Date("2026-12-01T15:00:00Z");
    const future = new Date("2026-12-01T20:00:00Z");

    const res = assessRoutineHealth({
      now,
      staleRoutesCount: 1,
      unresolvedDriftsCount: 1,
      programs: [
        {
          program: "LATAM_PASS",
          enabled: true,
          failureCount: 1,
          circuitOpenUntil: future,
          lastSuccessAt: null,
          lastError: "AUTH_REQUIRED",
        },
      ],
    });

    expect(res.status).toBe("degraded");
    expect(res.openCircuits).toHaveLength(1);
    expect(res.unresolvedDriftsCount).toBe(1);
  });
});
