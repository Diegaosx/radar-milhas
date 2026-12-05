import type { LegDirection, ProgramCode } from "@prisma/client";
import type { Page } from "playwright";
import type { FareCandidate, ScanRequest } from "../types/domain.js";
import {
  PlaybookProgramAdapter,
  withProgramProxyBrowserContext,
} from "./base-adapter.js";
import { loadPlaybook } from "../engine/playbook-store.js";
import { PlaybookRunner } from "../engine/playbook-runner.js";
import {
  buildScanTemplateVars,
  calibrateCalendarPromoCandidates,
  extractFaresFromJsonPayload,
  parseLatamCalendarDayLabel,
  parseLatamOfferCardText,
  parsePtBrDecimal,
  parsePtBrInteger,
} from "./parse-utils.js";

function mapEconomilhaProgram(label: string): { program: ProgramCode; airline: string } | null {
  const lower = label.toLowerCase();
  if (lower.includes("smiles")) return { program: "SMILES", airline: "GOL" };
  if (lower.includes("latam")) return { program: "LATAM_PASS", airline: "LATAM" };
  if (lower.includes("azul") || lower.includes("tudoazul")) {
    return { program: "TUDOAZUL", airline: "Azul" };
  }
  return null;
}

async function readLocatorTextsDuringNavigation(page: Page, selector: string): Promise<string[]> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await page.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => undefined);
    try {
      return await page.locator(selector).allInnerTexts();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isNavRace = /execution context was destroyed|most likely because of a navigation/i.test(msg);
      if (!isNavRace || attempt === 1) {
        return [];
      }
      await page.waitForTimeout(800);
    }
  }
  return [];
}

export class SmilesAdapter extends PlaybookProgramAdapter {
  readonly program = "SMILES" as const;
  readonly defaultAirline = "GOL";

  protected async extractFromDom(req: ScanRequest, page: Page): Promise<FareCandidate[]> {
    const blocks = await readLocatorTextsDuringNavigation(
      page,
      "article, [data-testid*='flight'], .flight-card",
    );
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
  protected override readonly preferDirectUrl = true;

  override async scan(req: ScanRequest) {
    const startedAt = Date.now();
    const playbook = await loadPlaybook(this.program);
    const runner = new PlaybookRunner();

    return withProgramProxyBrowserContext(this.program, async (_ctx, page) => {
      const outboundOutput = await runner.run(page, playbook, buildScanTemplateVars(req), {
        preferDirectUrl: true,
      });
      const outboundCandidates = await this.extractLegCandidates(
        req,
        "OUTBOUND",
        req.outboundDate,
        outboundOutput,
      );

      // Query inbound leg directly with trip=OW to bypass fare-selection modal steps
      const inboundReq: ScanRequest = {
        ...req,
        originIata: req.destinationIata,
        originCity: req.destinationCity,
        destinationIata: req.originIata,
        destinationCity: req.originCity,
        outboundDate: req.inboundDate,
      };
      const inboundOutput = await runner.run(page, playbook, buildScanTemplateVars(inboundReq), {
        preferDirectUrl: true,
      });
      const inboundCandidates = await this.extractLegCandidates(
        req,
        "INBOUND",
        req.inboundDate,
        inboundOutput,
      );

      return {
        program: this.program,
        candidates: [...outboundCandidates, ...inboundCandidates],
        healedPlaybook: outboundOutput.healedPlaybook || inboundOutput.healedPlaybook,
        durationMs: Date.now() - startedAt,
      };
    });
  }

  private async extractLegCandidates(
    req: ScanRequest,
    direction: LegDirection,
    travelDate: string,
    output: Awaited<ReturnType<PlaybookRunner["run"]>>,
  ): Promise<FareCandidate[]> {
    const fromJson = output.capturedPayloads.flatMap((captured) =>
      extractFaresFromJsonPayload(captured.body, {
        program: "LATAM_PASS",
        defaultAirline: "LATAM",
        cabin: req.cabin,
        defaultDirection: direction,
        fallbackDate: travelDate,
      }),
    );
    if (fromJson.length > 0) return fromJson;

    const cards = await output.finalPage
      .locator("div[role='button']:has-text('milhas')")
      .allInnerTexts()
      .catch(() => []);

    const candidates: FareCandidate[] = [];
    for (const text of cards.slice(0, 30)) {
      const parsed = parseLatamOfferCardText(text, {
        cabin: req.cabin,
        direction,
        travelDate,
      });
      if (parsed) candidates.push(parsed);
    }

    if (candidates.length === 0) return candidates;
    const reference = candidates.reduce((best, cur) => (cur.miles < best.miles ? cur : best));
    const calendarDays = await this.extractOpenCalendarDays(output.finalPage);
    if (calendarDays.length === 0) return candidates;

    const calibrated = calibrateCalendarPromoCandidates({
      reference,
      calendarDays,
    });
    const extraCalendarDays = calibrated.filter((c) => c.travelDate !== reference.travelDate);
    return [...candidates, ...extraCalendarDays];
  }

  private async extractOpenCalendarDays(
    page: Page,
  ): Promise<Array<{ travelDate: string; priceBrl: number }>> {
    const collected = new Map<string, number>();
    try {
      const updBtn = page.locator("button:has-text('Atualizar busca')").first();
      if ((await updBtn.count()) === 0) return [];
      await updBtn.click({ timeout: 3000 });
      await page.waitForTimeout(800);

      const idaInp = page
        .locator("input[aria-label*='Escolha a data de ida']")
        .first();
      if ((await idaInp.count()) === 0) return [];
      await idaInp.click({ timeout: 3000 });
      await page.waitForTimeout(1000);

      for (let swipe = 0; swipe < 5; swipe += 1) {
        const labels = await page
          .locator("button[aria-label*='BRL']")
          .evaluateAll((els) => els.map((el) => el.getAttribute("aria-label") ?? ""))
          .catch(() => [] as string[]);
        for (const lbl of labels) {
          const parsed = parseLatamCalendarDayLabel(lbl);
          if (parsed) collected.set(parsed.travelDate, parsed.priceBrl);
        }
        if (swipe === 4) break;
        const nextBtn = page.locator("button[aria-label='Avança ao mês seguinte']").first();
        if ((await nextBtn.count()) === 0) break;
        await nextBtn.click({ timeout: 2500 });
        await page.waitForTimeout(700);
      }
    } catch {
      // Calendar drawer is optional enrichment; keep single-day offer candidates cleanly
    }
    return [...collected.entries()].map(([travelDate, priceBrl]) => ({ travelDate, priceBrl }));
  }

  protected async extractFromDom(req: ScanRequest, page: Page): Promise<FareCandidate[]> {
    const cards = await page
      .locator("div[role='button']:has-text('milhas')")
      .allInnerTexts()
      .catch(() => []);
    const candidates: FareCandidate[] = [];
    for (const text of cards.slice(0, 30)) {
      const parsed = parseLatamOfferCardText(text, {
        cabin: req.cabin,
        direction: "OUTBOUND",
        travelDate: req.outboundDate,
      });
      if (parsed) candidates.push(parsed);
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
