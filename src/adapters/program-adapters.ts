import type { LegDirection, ProgramCode } from "@prisma/client";
import type { Page } from "playwright";
import type { FareCandidate, ScanRequest } from "../types/domain.js";
import { PlaybookProgramAdapter } from "./base-adapter.js";
import { parsePtBrDecimal, parsePtBrInteger } from "./parse-utils.js";

function mapEconomilhaProgram(label: string): { program: ProgramCode; airline: string } | null {
  const lower = label.toLowerCase();
  if (lower.includes("smiles")) return { program: "SMILES", airline: "GOL" };
  if (lower.includes("latam")) return { program: "LATAM_PASS", airline: "LATAM" };
  if (lower.includes("azul") || lower.includes("tudoazul")) {
    return { program: "TUDOAZUL", airline: "Azul" };
  }
  return null;
}

export class SmilesAdapter extends PlaybookProgramAdapter {
  readonly program = "SMILES" as const;
  readonly defaultAirline = "GOL";

  protected async extractFromDom(req: ScanRequest, page: Page): Promise<FareCandidate[]> {
    const blocks = await page.locator("article, [data-testid*='flight'], .flight-card").allInnerTexts();
    const candidates: FareCandidate[] = [];
    for (const text of blocks.slice(0, 20)) {
      const milesMatch = /([\d.]{4,})\s*milhas/i.exec(text);
      if (!milesMatch) continue;
      const miles = parsePtBrInteger(milesMatch[1]);
      if (!miles) continue;
      const taxMatch = /R\$\s*([\d.,]+)/i.exec(text);
      candidates.push({
        program: "SMILES",
        airline: "GOL",
        cabin: req.cabin,
        direction: "OUTBOUND",
        travelDate: req.outboundDate,
        miles,
        taxesBrl: taxMatch ? parsePtBrDecimal(taxMatch[1]) : null,
        sourceMode: "OFFICIAL_DOM",
      });
    }
    return candidates;
  }
}

export class TudoAzulAdapter extends PlaybookProgramAdapter {
  readonly program = "TUDOAZUL" as const;
  readonly defaultAirline = "Azul";

  protected async extractFromDom(req: ScanRequest, page: Page): Promise<FareCandidate[]> {
    const text = await page.locator("body").innerText().catch(() => "");
    const candidates: FareCandidate[] = [];
    const regex = /([\d.]{4,})\s*pontos/gi;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null && candidates.length < 15) {
      const miles = parsePtBrInteger(match[1]);
      if (!miles) continue;
      candidates.push({
        program: "TUDOAZUL",
        airline: "Azul",
        cabin: req.cabin,
        direction: "OUTBOUND",
        travelDate: req.outboundDate,
        miles,
        sourceMode: "OFFICIAL_DOM",
      });
    }
    return candidates;
  }
}

export class LatamPassAdapter extends PlaybookProgramAdapter {
  readonly program = "LATAM_PASS" as const;
  readonly defaultAirline = "LATAM";

  protected async extractFromDom(req: ScanRequest, page: Page): Promise<FareCandidate[]> {
    const cards = await page.locator("li[data-testid*='flight'], [class*='FlightCard']").allInnerTexts();
    const candidates: FareCandidate[] = [];
    for (const text of cards.slice(0, 20)) {
      const milesMatch = /([\d.]{4,})\s*(milhas|pts|pontos)/i.exec(text);
      if (!milesMatch) continue;
      const miles = parsePtBrInteger(milesMatch[1]);
      if (!miles) continue;
      const taxMatch = /R\$\s*([\d.,]+)/i.exec(text);
      candidates.push({
        program: "LATAM_PASS",
        airline: "LATAM",
        cabin: req.cabin,
        direction: "OUTBOUND",
        travelDate: req.outboundDate,
        miles,
        taxesBrl: taxMatch ? parsePtBrDecimal(taxMatch[1]) : null,
        sourceMode: "OFFICIAL_DOM",
      });
    }
    return candidates;
  }
}

export class EconomilhaAdapter extends PlaybookProgramAdapter {
  readonly program = "ECONOMILHA" as const;
  readonly defaultAirline = "EconoMilha";
  protected override readonly preferDirectUrl = true;

  protected async extractFromDom(req: ScanRequest, page: Page): Promise<FareCandidate[]> {
    const labels = await page
      .locator("button[aria-label^='Ver detalhes do voo']")
      .all();

    const candidates: FareCandidate[] = [];
    for (const btn of labels) {
      const text = await btn.innerText().catch(() => "");
      const milesMatch = /([\d.]{4,})\s*milhas/i.exec(text);
      if (!milesMatch) continue;
      const miles = parsePtBrInteger(milesMatch[1]);
      if (!miles) continue;

      const mapped = mapEconomilhaProgram(text);
      if (!mapped) continue;

      const isInbound = text.includes("Volta") && !text.includes("Ida\n");
      const direction: LegDirection = isInbound ? "INBOUND" : "OUTBOUND";
      const taxMatch = /R\$\s*([\d.,]+)\s*de taxas/i.exec(text);
      const flightMatch = /·\s*([A-Z0-9]{4,8})\b/.exec(text);
      const seatsMatch = /(\d+)\s*assento/i.exec(text);

      candidates.push({
        program: mapped.program,
        airline: mapped.airline,
        cabin: req.cabin,
        direction,
        travelDate: direction === "INBOUND" ? req.inboundDate : req.outboundDate,
        miles,
        taxesBrl: taxMatch ? parsePtBrDecimal(taxMatch[1]) : null,
        stops: text.includes("Direto") ? 0 : 1,
        seatsAvailable: seatsMatch ? Number.parseInt(seatsMatch[1], 10) : null,
        flightCode: flightMatch ? flightMatch[1] : null,
        sourceMode: "ECONOMILHA_PREVIEW_CACHE",
      });
    }
    return candidates;
  }
}
