const PT_MONTH_ABBR = [
    "Jan",
    "Fev",
    "Mar",
    "Abr",
    "Mai",
    "Jun",
    "Jul",
    "Ago",
    "Set",
    "Out",
    "Nov",
    "Dez",
];
const PT_MONTH_FULL = [
    "janeiro",
    "fevereiro",
    "março",
    "abril",
    "maio",
    "junho",
    "julho",
    "agosto",
    "setembro",
    "outubro",
    "novembro",
    "dezembro",
];
function parseIsoDate(isoDate) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
    if (!match) {
        throw new Error(`Invalid ISO date expected YYYY-MM-DD, got: ${isoDate}`);
    }
    return {
        year: Number(match[1]),
        month: Number(match[2]),
        day: Number(match[3]),
    };
}
function pad2(n) {
    return String(n).padStart(2, "0");
}
/**
 * Compresses ISO dates (YYYY-MM-DD) into grouped monthly range strings:
 * e.g. ["2027-02-02","2027-02-03","2027-02-09","2027-02-10","2027-02-11","2027-02-12"]
 * -> "Fev/27:02,03,09 a 12"
 */
export function compressPromotionalDates(isoDates) {
    if (isoDates.length === 0)
        return "";
    const uniqueSorted = [...new Set(isoDates)].sort();
    const byMonth = new Map();
    for (const iso of uniqueSorted) {
        const { year, month, day } = parseIsoDate(iso);
        const key = `${year}-${pad2(month)}`;
        const list = byMonth.get(key) ?? [];
        list.push(day);
        byMonth.set(key, list);
    }
    const lines = [];
    for (const [monthKey, days] of [...byMonth.entries()].sort()) {
        const [yearStr, monthStr] = monthKey.split("-");
        const label = `${PT_MONTH_ABBR[Number(monthStr) - 1]}/${yearStr.slice(-2)}`;
        days.sort((a, b) => a - b);
        const segments = [];
        let rangeStart = days[0];
        let prev = days[0];
        const pushSegment = (start, end) => {
            if (start === end) {
                segments.push(pad2(start));
            }
            else if (end === start + 1) {
                // Two adjacent days match the print convention: "02,03" instead of "02 a 03"
                segments.push(`${pad2(start)},${pad2(end)}`);
            }
            else {
                segments.push(`${pad2(start)} a ${pad2(end)}`);
            }
        };
        for (let i = 1; i < days.length; i += 1) {
            if (days[i] === prev + 1) {
                prev = days[i];
            }
            else {
                pushSegment(rangeStart, prev);
                rangeStart = days[i];
                prev = days[i];
            }
        }
        pushSegment(rangeStart, prev);
        lines.push(`${label}:${segments.join(",")}`);
    }
    return lines.join("\n");
}
/**
 * Formats YYYY-MM-DD as "30 de dezembro de 2026" for matching LATAM aria-labels.
 */
export function formatPortugueseFullDate(isoDate) {
    const { year, month, day } = parseIsoDate(isoDate);
    return `${day} de ${PT_MONTH_FULL[month - 1]} de ${year}`;
}
/**
 * Returns 12:00 UTC epoch ms for YYYY-MM-DD so BRT (UTC-3) conversion stays on the same calendar day.
 */
export function toNoonUtcEpochMs(isoDate) {
    const { year, month, day } = parseIsoDate(isoDate);
    return Date.UTC(year, month - 1, day, 12, 0, 0, 0);
}
export function addDaysIso(isoDate, deltaDays) {
    const ms = toNoonUtcEpochMs(isoDate) + deltaDays * 86_400_000;
    return new Date(ms).toISOString().slice(0, 10);
}
//# sourceMappingURL=date-ranges.js.map