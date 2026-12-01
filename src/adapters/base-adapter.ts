import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { ProgramCode } from "@prisma/client";
import { chromium, type BrowserContext, type Page } from "playwright";
import { env } from "../config/env.js";
import { loadPlaybook } from "../engine/playbook-store.js";
import { PlaybookRunner, type PlaybookRunOutput } from "../engine/playbook-runner.js";
import type { FareCandidate, ScanRequest, ScanResult } from "../types/domain.js";
import { buildScanTemplateVars, extractFaresFromJsonPayload } from "./parse-utils.js";

export interface ProgramScraperAdapter {
  readonly program: ProgramCode;
  readonly defaultAirline: string;
  scan(req: ScanRequest): Promise<ScanResult>;
}

function resolveBrowserExecutablePath(): string | undefined {
  if (process.env.PLAYWRIGHT_EXECUTABLE_PATH && existsSync(process.env.PLAYWRIGHT_EXECUTABLE_PATH)) {
    return process.env.PLAYWRIGHT_EXECUTABLE_PATH;
  }
  const pwDefault = chromium.executablePath();
  if (existsSync(pwDefault)) return pwDefault;

  const fallbacks = [
    "/root/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  return fallbacks.find((candidate) => existsSync(candidate));
}

export async function withProgramBrowserContext<T>(
  program: ProgramCode,
  fn: (context: BrowserContext, page: Page) => Promise<T>,
): Promise<T> {
  const profileDir = path.resolve(env.BROWSER_PROFILES_DIR, program.toLowerCase());
  await fs.mkdir(profileDir, { recursive: true });

  const executablePath = resolveBrowserExecutablePath();
  const context = await chromium.launchPersistentContext(profileDir, {
    headless: env.PLAYWRIGHT_HEADLESS,
    ...(executablePath ? { executablePath } : {}),
    viewport: { width: 1440, height: 900 },
    locale: "pt-BR",
    timezoneId: "America/Sao_Paulo",
    args: ["--disable-blink-features=AutomationControlled", "--no-sandbox"],
  });

  try {
    const page = context.pages()[0] ?? (await context.newPage());
    return await fn(context, page);
  } finally {
    await context.close();
  }
}

export abstract class PlaybookProgramAdapter implements ProgramScraperAdapter {
  abstract readonly program: ProgramCode;
  abstract readonly defaultAirline: string;
  protected readonly preferDirectUrl: boolean = false;
  private readonly runner = new PlaybookRunner();

  async scan(req: ScanRequest): Promise<ScanResult> {
    const startedAt = Date.now();
    const playbook = await loadPlaybook(this.program);
    const vars = buildScanTemplateVars(req);

    return withProgramBrowserContext(this.program, async (_ctx, page) => {
      const output = await this.runner.run(page, playbook, vars, {
        preferDirectUrl: this.preferDirectUrl && playbook.supportsDirectUrl,
      });

      const candidates = await this.extractCandidates(req, output);
      return {
        program: this.program,
        candidates,
        healedPlaybook: output.healedPlaybook,
        durationMs: Date.now() - startedAt,
      };
    });
  }

  protected async extractCandidates(
    req: ScanRequest,
    output: PlaybookRunOutput,
  ): Promise<FareCandidate[]> {
    const fromNetwork: FareCandidate[] = [];
    for (const captured of output.capturedPayloads) {
      fromNetwork.push(
        ...extractFaresFromJsonPayload(captured.body, {
          program: this.program,
          defaultAirline: this.defaultAirline,
          cabin: req.cabin,
          defaultDirection: "OUTBOUND",
          fallbackDate: req.outboundDate,
        }),
      );
    }

    if (fromNetwork.length > 0) {
      return fromNetwork;
    }

    return this.extractFromDom(req, output.finalPage);
  }

  protected abstract extractFromDom(
    req: ScanRequest,
    page: Page,
  ): Promise<FareCandidate[]>;
}
