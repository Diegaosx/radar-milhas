import { describe, expect, it } from "vitest";
import {
  compressPromotionalDates,
  formatPortugueseFullDate,
  toNoonUtcEpochMs,
} from "../src/services/date-ranges.js";

describe("date-ranges", () => {
  it("compresses LATAM Orlando outbound dates accurately", () => {
    const dates = [
      ...Array.from({ length: 14 }, (_, i) => `2027-02-${String(i + 15).padStart(2, "0")}`),
      ...Array.from({ length: 18 }, (_, i) => `2027-03-${String(i + 1).padStart(2, "0")}`),
      ...Array.from({ length: 11 }, (_, i) => `2027-04-${String(i + 21).padStart(2, "0")}`),
      "2027-04-01",
      "2027-04-04",
      "2027-04-05",
      "2027-04-06",
    ].filter((d) => !d.startsWith("2027-04-2") && !d.startsWith("2027-04-3"));

    const mcoInbound = [
      "2027-02-26",
      "2027-03-01", "2027-03-02", "2027-03-03", "2027-03-04", "2027-03-05", "2027-03-06",
      "2027-03-08", "2027-03-09", "2027-03-10", "2027-03-11", "2027-03-12",
      "2027-03-14", "2027-03-15", "2027-03-16", "2027-03-17", "2027-03-18",
      "2027-03-21", "2027-03-22", "2027-03-23", "2027-03-24", "2027-03-25",
      "2027-03-30", "2027-03-31",
      "2027-04-01", "2027-04-02", "2027-04-04",
      "2027-04-06", "2027-04-07", "2027-04-08",
      "2027-04-11", "2027-04-12", "2027-04-13",
    ];

    expect(compressPromotionalDates(dates)).toBe(
      "Fev/27:15 a 28\nMar/27:01 a 18\nAbr/27:01,04 a 06",
    );
    expect(compressPromotionalDates(mcoInbound)).toBe(
      "Fev/27:26\nMar/27:01 a 06,08 a 12,14 a 18,21 a 25,30,31\nAbr/27:01,02,04,06 a 08,11 a 13",
    );
  });

  it("formats Portuguese date labels for LATAM calendar matching", () => {
    expect(formatPortugueseFullDate("2026-12-30")).toBe("30 de dezembro de 2026");
    expect(formatPortugueseFullDate("2027-01-05")).toBe("5 de janeiro de 2027");
  });

  it("builds 12:00 UTC epoch ms so BRT timezone never shifts the calendar day", () => {
    const ms = toNoonUtcEpochMs("2026-12-30");
    expect(new Date(ms).toISOString()).toBe("2026-12-30T12:00:00.000Z");
  });
});
