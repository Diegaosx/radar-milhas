import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { ProgramCode } from "@prisma/client";
import { chromium, type BrowserContext, type Page } from "playwright";
import { env } from "../config/env.js";
import { loadPlaybook } from "../engine/playbook-store.js";
import { PlaybookRunner, type PlaybookRunOutput } from "../engine/playbook-runner.js";
import { type FareCandidate, type ScanRequest, type ScanResult, ScraperAdapterError } from "../types/domain.js";
import { buildScanTemplateVars, extractFaresFromJsonPayload } from "./parse-utils.js";

export interface ProgramScraperAdapter {
  readonly program: ProgramCode;
  readonly defaultAirline: string;
  scan(req: ScanRequest): Promise<ScanResult>;
}

export interface PlaywrightProxyConfig {
  server: string;
  username?: string;
  password?: string;
}

const proxyEscalatedUntilByProgram = new Map<ProgramCode, number>();
const profileLocks = new Map<string, Promise<void>>();

async function withProfileLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = profileLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => current);
  profileLocks.set(key, chained);

  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (profileLocks.get(key) === chained) {
      profileLocks.delete(key);
    }
  }
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function cleanupStaleProfileLocks(profileDir: string): Promise<void> {
  const lockPath = path.join(profileDir, "SingletonLock");
  let linkTarget: string;
  try {
    linkTarget = await fs.readlink(lockPath);
  } catch {
    return;
  }

  const pidMatch = /-(\d+)$/.exec(linkTarget);
  const pid = pidMatch ? Number.parseInt(pidMatch[1], 10) : NaN;
  if (isProcessAlive(pid)) {
    return;
  }

  for (const name of ["SingletonLock", "SingletonSocket", "SingletonCookie"]) {
    await fs.rm(path.join(profileDir, name), { force: true }).catch(() => undefined);
  }
}

export function parsePlaywrightProxyConfig(proxyUrl: string): PlaywrightProxyConfig | undefined {
  const trimmed = proxyUrl.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (!parsed.hostname) return undefined;
    const portPart = parsed.port ? `:${parsed.port}` : "";
    const server = `${parsed.protocol}//${parsed.hostname}${portPart}`;
    return {
      server,
      ...(parsed.username ? { username: decodeURIComponent(parsed.username) } : {}),
      ...(parsed.password ? { password: decodeURIComponent(parsed.password) } : {}),
    };
  } catch {
    return undefined;
  }
}

export function shouldEscalateProxyError(err: unknown): boolean {
  if (err instanceof ScraperAdapterError) {
    return err.kind === "ANTI_BOT_GATE" || err.kind === "TRANSIENT_TIMEOUT";
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /access denied|403|captcha|verify you are human|timeout|econnreset|err_empty_response/i.test(
    msg,
  );
}

export function resetProxyEscalationCache(): void {
  proxyEscalatedUntilByProgram.clear();
}

export async function runWithProxyFallback<T>(
  program: ProgramCode,
  runAttempt: (useProxy: boolean) => Promise<T>,
  opts?: {
    mode?: "off" | "fallback" | "always";
    hasProxy?: boolean;
    nowMs?: number;
    ttlMs?: number;
  },
): Promise<T> {
  const mode = opts?.mode ?? env.RESIDENTIAL_PROXY_MODE;
  const hasProxy = opts?.hasProxy ?? Boolean(parsePlaywrightProxyConfig(env.RESIDENTIAL_PROXY_URL));
  const nowMs = opts?.nowMs ?? Date.now();
  const ttlMs = opts?.ttlMs ?? 60 * 60_000;

  if (!hasProxy || mode === "off") {
    return runAttempt(false);
  }
  if (mode === "always") {
    return runAttempt(true);
  }

  const cachedUntil = proxyEscalatedUntilByProgram.get(program) ?? 0;
  if (cachedUntil > nowMs) {
    try {
      return await runAttempt(true);
    } catch (err) {
      proxyEscalatedUntilByProgram.delete(program);
      throw err;
    }
  }

  try {
    return await runAttempt(false);
  } catch (err) {
    if (!shouldEscalateProxyError(err)) {
      throw err;
    }
    const result = await runAttempt(true);
    proxyEscalatedUntilByProgram.set(program, nowMs + ttlMs);
    return result;
  }
}

function resolveBrowserExecutablePath(): string | undefined {
  if (process.env.PLAYWRIGHT_EXECUTABLE_PATH && existsSync(process.env.PLAYWRIGHT_EXECUTABLE_PATH)) {
    return process.env.PLAYWRIGHT_EXECUTABLE_PATH;
  }
  const preferredSystemChrome = [
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/root/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome",
  ];
  const systemChrome = preferredSystemChrome.find((candidate) => existsSync(candidate));
  if (systemChrome) return systemChrome;

  const pwDefault = chromium.executablePath();
  return existsSync(pwDefault) ? pwDefault : undefined;
}

export async function withProgramBrowserContext<T>(
  program: ProgramCode,
  fn: (context: BrowserContext, page: Page) => Promise<T>,
  options?: { useProxy?: boolean },
): Promise<T> {
  const useProxy = options?.useProxy ?? false;
  const proxyConfig = useProxy ? parsePlaywrightProxyConfig(env.RESIDENTIAL_PROXY_URL) : undefined;
  const suffix = proxyConfig ? `${program.toLowerCase()}-res` : program.toLowerCase();
  const profileDir = path.resolve(env.BROWSER_PROFILES_DIR, suffix);
  return withProfileLock(suffix, async () => {
    await fs.mkdir(profileDir, { recursive: true });
    await cleanupStaleProfileLocks(profileDir);

    const executablePath = resolveBrowserExecutablePath();
    const launchArgs = ["--disable-blink-features=AutomationControlled", "--no-sandbox"];
    if (env.PLAYWRIGHT_HEADLESS) {
      launchArgs.unshift("--headless=new");
    }

    const context = await chromium.launchPersistentContext(profileDir, {
      headless: env.PLAYWRIGHT_HEADLESS,
      ...(executablePath ? { executablePath } : {}),
      ...(proxyConfig ? { proxy: proxyConfig } : {}),
      ignoreDefaultArgs: ["--enable-automation"],
      userAgent:
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36",
      extraHTTPHeaders: {
        "Accept-Language": "pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7",
      },
      viewport: { width: 1440, height: 900 },
      locale: "pt-BR",
      timezoneId: "America/Sao_Paulo",
      args: launchArgs,
    });

    await context.addInitScript(() => {
      Object.defineProperty(navigator, "webdriver", { get: () => undefined });
    });

    try {
      const page = context.pages()[0] ?? (await context.newPage());
      return await fn(context, page);
    } finally {
      await context.close();
    }
  });
}

export function withProgramProxyBrowserContext<T>(
  program: ProgramCode,
  fn: (context: BrowserContext, page: Page) => Promise<T>,
): Promise<T> {
  return runWithProxyFallback(program, (useProxy) =>
    withProgramBrowserContext(program, fn, { useProxy }),
  );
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

    return withProgramProxyBrowserContext(this.program, async (_ctx, page) => {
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
