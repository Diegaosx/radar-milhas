import fs from "node:fs/promises";
import path from "node:path";
import type { Locator, Page, Response } from "playwright";
import { env } from "../config/env.js";
import { prisma } from "../db/prisma.js";
import { ScraperAdapterError, type AdapterErrorKind } from "../types/domain.js";
import { applyHealedLocatorToStep, findHealedLocator } from "./healer.js";
import { savePlaybook } from "./playbook-store.js";
import type {
  BatchStep,
  DomCandidateElement,
  LocatorStrategy,
  PlaybookGuards,
  SitePlaybook,
} from "./playbook-types.js";

export interface CapturedNetworkPayload {
  ruleName: string;
  url: string;
  status: number;
  body: unknown;
}

export interface PlaybookRunOutput {
  finalPage: Page;
  capturedPayloads: CapturedNetworkPayload[];
  healedPlaybook: boolean;
  playbook: SitePlaybook;
}

export function renderTemplate(
  template: string,
  vars: Record<string, string | number>,
): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
    const val = vars[key];
    return val === undefined ? "" : String(val);
  });
}

function buildLocator(
  page: Page,
  strategy: LocatorStrategy,
  vars: Record<string, string | number>,
): Locator {
  switch (strategy.strategy) {
    case "label": {
      const val = renderTemplate(strategy.value, vars);
      return page.getByLabel(val).first();
    }
    case "ariaLabel": {
      const val = renderTemplate(strategy.value, vars);
      return page.locator(`[aria-label="${val.replace(/"/g, '\\"')}"]`).first();
    }
    case "placeholder": {
      const val = renderTemplate(strategy.value, vars);
      return page.getByPlaceholder(val).first();
    }
    case "role": {
      const name = renderTemplate(strategy.name, vars);
      return page
        .getByRole(strategy.role as Parameters<Page["getByRole"]>[0], { name })
        .first();
    }
    case "text": {
      const val = renderTemplate(strategy.value, vars);
      return page.getByText(val).first();
    }
    case "css": {
      const val = renderTemplate(strategy.value, vars);
      return page.locator(val).first();
    }
  }
}

async function resolveFirstWorkingLocator(
  page: Page,
  locators: LocatorStrategy[],
  vars: Record<string, string | number>,
  timeoutMs: number,
): Promise<Locator | null> {
  const perAttemptMs = Math.max(800, Math.floor(timeoutMs / Math.max(1, locators.length)));
  for (const strategy of locators) {
    const loc = buildLocator(page, strategy, vars);
    try {
      await loc.waitFor({ state: "visible", timeout: perAttemptMs });
      return loc;
    } catch {
      // Try next fallback locator
    }
  }
  return null;
}

async function detectGuardFailure(
  page: Page,
  guards: PlaybookGuards,
): Promise<{ kind: AdapterErrorKind; reason: string } | null> {
  const url = page.url().toLowerCase();
  for (const pattern of guards.authUrlIncludes ?? []) {
    if (url.includes(pattern.toLowerCase())) {
      return {
        kind: "AUTH_REQUIRED",
        reason: `Redirecionado para login (${page.url()})`,
      };
    }
  }

  let bodyText = "";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await page.waitForLoadState("domcontentloaded", { timeout: 2500 }).catch(() => {});
    try {
      const title = await page.title().catch(() => "");
      const body = await page.locator("body").innerText({ timeout: 2000 });
      bodyText = `${title}\n${body}`.toLowerCase();
      break;
    } catch {
      if (attempt === 1) return null;
      await page.waitForTimeout(350);
    }
  }

  for (const antiBot of guards.antiBotTextIncludes ?? []) {
    if (bodyText.includes(antiBot.toLowerCase())) {
      return { kind: "ANTI_BOT_GATE", reason: `Desafio anti-bot detectado: ${antiBot}` };
    }
  }
  const networkMarkers = [
    "err_proxy_connection_failed",
    "err_tunnel_connection_failed",
    "there is something wrong with the proxy server",
    "err_internet_disconnected",
  ];
  for (const marker of networkMarkers) {
    if (bodyText.includes(marker)) {
      return {
        kind: "TRANSIENT_TIMEOUT",
        reason: `Falha de rede ou proxy ao carregar pagina (${marker.toUpperCase()})`,
      };
    }
  }
  for (const expired of guards.expiredTextIncludes ?? []) {
    if (bodyText.includes(expired.toLowerCase())) {
      return { kind: "TRANSIENT_TIMEOUT", reason: `Sessao expirada na pagina: ${expired}` };
    }
  }
  for (const errText of guards.errorTextIncludes ?? []) {
    if (bodyText.includes(errText.toLowerCase())) {
      return { kind: "TRANSIENT_TIMEOUT", reason: `Erro transitorio exibido: ${errText}` };
    }
  }

  return null;
}

async function collectDomCandidates(page: Page): Promise<DomCandidateElement[]> {
  return page.evaluate(() => {
    const collected: Element[] = [];
    const walk = (root: Document | ShadowRoot) => {
      for (const el of root.querySelectorAll("*")) {
        if (
          el.matches(
            "input, textarea, select, button, [role='button'], [role='option'], [role='combobox']",
          )
        ) {
          collected.push(el);
        }
        if ((el as HTMLElement).shadowRoot) {
          walk((el as HTMLElement).shadowRoot!);
        }
      }
    };
    walk(document);

    return collected.slice(0, 250).map((el) => {
      const id = el.id || undefined;
      const associatedLabel = id
        ? document.querySelector(`label[for="${CSS.escape(id)}"]`)?.textContent?.trim()
        : undefined;
      return {
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute("role") ?? undefined,
        ariaLabel: el.getAttribute("aria-label") ?? associatedLabel ?? undefined,
        placeholder: el.getAttribute("placeholder") ?? undefined,
        text: (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 120),
        id,
        name: el.getAttribute("name") ?? undefined,
      };
    });
  });
}

async function recordDriftArtifact(
  program: SitePlaybook["program"],
  stepId: string,
  errorType: AdapterErrorKind,
  page: Page,
  message: string,
  autoHealed: boolean,
  domCandidates?: DomCandidateElement[],
): Promise<{ screenshotPath?: string; domSnapshot?: string }> {
  const stamp = Date.now();
  const dir = path.resolve(env.ARTIFACTS_DIR, "drift");
  await fs.mkdir(dir, { recursive: true });

  const base = `${program.toLowerCase()}-${stepId}-${stamp}`;
  const screenshotPath = path.join(dir, `${base}.png`);
  let domSnapshot: string | undefined;

  try {
    await page.screenshot({ path: screenshotPath, fullPage: false });
  } catch {
    // Page might have closed
  }

  if (domCandidates) {
    domSnapshot = JSON.stringify(domCandidates.slice(0, 80));
    await fs.writeFile(path.join(dir, `${base}.dom.json`), domSnapshot, "utf8");
  }

  try {
    await prisma.selectorDriftEvent.create({
      data: {
        program,
        stepId,
        errorType,
        pageUrl: page.url(),
        message,
        domSnapshot,
        screenshotPath,
        autoHealed,
      },
    });
  } catch {
    // Continue gracefully when DB is offline
  }

  return { screenshotPath, domSnapshot };
}

async function executeSingleStep(
  page: Page,
  step: BatchStep,
  vars: Record<string, string | number>,
): Promise<boolean> {
  const timeoutMs = step.timeoutMs ?? 5000;

  if (step.action === "wait") {
    await page.waitForTimeout(step.waitAfterMs ?? timeoutMs);
    return true;
  }

  if (step.action === "pickDateByLabel") {
    const maxMonths = 6;
    let reopened = false;
    for (let m = 0; m <= maxMonths; m += 1) {
      const attemptTimeoutMs = m === 0 ? timeoutMs : Math.min(timeoutMs, 2500);
      let target = await resolveFirstWorkingLocator(page, step.locators, vars, attemptTimeoutMs);
      if (!target && m === 0 && !reopened && step.reopenLocators?.length) {
        const calendarVisible = await page
          .locator("[data-testid^='calendar-day-'], [role='gridcell']")
          .first()
          .isVisible()
          .catch(() => false);
        if (!calendarVisible) {
          reopened = true;
          const opener = await resolveFirstWorkingLocator(page, step.reopenLocators, vars, 2000);
          if (opener) {
            await opener.click({ timeout: 3000 }).catch(() => {});
            await page.waitForTimeout(400);
            target = await resolveFirstWorkingLocator(page, step.locators, vars, 2000);
          }
        }
      }
      if (target) {
        try {
          await target.click({ timeout: timeoutMs });
        } catch {
          return false;
        }
        if (step.waitAfterMs) await page.waitForTimeout(step.waitAfterMs);
        return true;
      }
      if (m === maxMonths || !step.nextMonthLocators?.length) break;
      const nextBtn = await resolveFirstWorkingLocator(page, step.nextMonthLocators, vars, 2000);
      if (!nextBtn) break;
      try {
        await nextBtn.click({ timeout: 5000 });
      } catch {
        return false;
      }
      await page.waitForTimeout(400);
    }
    return false;
  }

  const target = await resolveFirstWorkingLocator(page, step.locators, vars, timeoutMs);
  if (!target) return false;

  try {
    if (step.action === "click") {
      await target.click({ timeout: timeoutMs });
    } else if (step.action === "fill") {
      const val = renderTemplate(step.value ?? "", vars);
      await target.click({ timeout: timeoutMs }).catch(() => {});
      await page.waitForTimeout(150);
      await target.fill("", { timeout: timeoutMs }).catch(() => {});
      if (val.length <= 16) {
        await target.pressSequentially(val, { delay: 50 });
      } else {
        await target.fill(val, { timeout: timeoutMs });
      }
      const currentVal = await target.inputValue().catch(() => val);
      if (currentVal.trim() !== val.trim()) {
        await target.fill(val, { timeout: timeoutMs }).catch(() => {});
      }
    }
  } catch {
    return false;
  }

  if (step.waitAfterMs) {
    await page.waitForTimeout(step.waitAfterMs);
  }
  return true;
}

export class PlaybookRunner {
  async run(
    page: Page,
    initialPlaybook: SitePlaybook,
    vars: Record<string, string | number>,
    options?: { preferDirectUrl?: boolean },
  ): Promise<PlaybookRunOutput> {
    let playbook = initialPlaybook;
    let healedPlaybook = false;
    const capturedPayloads: CapturedNetworkPayload[] = [];

    const attachInterceptors = (targetPage: Page) => {
      targetPage.on("response", async (res: Response) => {
        const url = res.url();
        const method = res.request().method();
        for (const rule of playbook.networkInterceptors) {
          const methodMatch = rule.methods.includes(method);
          const urlMatch = rule.urlIncludes.some((part) => url.includes(part));
          if (!methodMatch || !urlMatch) continue;
          const contentType = res.headers()["content-type"] ?? "";
          if (!contentType.includes("json")) continue;
          try {
            const body = await res.json();
            capturedPayloads.push({
              ruleName: rule.name,
              url,
              status: res.status(),
              body,
            });
          } catch {
            // Non-JSON or body already evicted
          }
        }
      });
    };

    attachInterceptors(page);

    const startUrl =
      options?.preferDirectUrl && playbook.supportsDirectUrl && playbook.directSearchUrlTemplate
        ? renderTemplate(playbook.directSearchUrlTemplate, vars)
        : playbook.baseUrl;

    let gotoErrorMsg: string | null = null;
    try {
      await page.goto(startUrl, { waitUntil: "domcontentloaded", timeout: 45_000 });
    } catch (err) {
      gotoErrorMsg = err instanceof Error ? err.message : String(err);
    }
    if (
      gotoErrorMsg &&
      /err_proxy_connection_failed|err_tunnel_connection_failed|err_connection_refused|err_name_not_resolved/i.test(
        gotoErrorMsg,
      )
    ) {
      throw new ScraperAdapterError(
        "TRANSIENT_TIMEOUT",
        playbook.program,
        "initial-navigation",
        `Falha de conexao ao navegar (${gotoErrorMsg.split("\n")[0]})`,
        { pageUrl: startUrl },
      );
    }
    await page.waitForTimeout(1500);

    const initialGuard = await detectGuardFailure(page, playbook.guards);
    if (initialGuard) {
      const artifact = await recordDriftArtifact(
        playbook.program,
        "initial-navigation",
        initialGuard.kind,
        page,
        initialGuard.reason,
        false,
      );
      throw new ScraperAdapterError(
        initialGuard.kind,
        playbook.program,
        "initial-navigation",
        initialGuard.reason,
        { pageUrl: page.url(), ...artifact },
      );
    }

    // Fast path: direct URL did not trigger UI form steps if caller skipped them
    if (options?.preferDirectUrl && playbook.supportsDirectUrl && playbook.directSearchUrlTemplate) {
      await page.waitForTimeout(6500);
      const postDirectGuard = await detectGuardFailure(page, playbook.guards);
      if (postDirectGuard) {
        throw new ScraperAdapterError(
          postDirectGuard.kind,
          playbook.program,
          "direct-url-wait",
          postDirectGuard.reason,
          { pageUrl: page.url() },
        );
      }
      return { finalPage: page, capturedPayloads, healedPlaybook, playbook };
    }

    // 1. Preconditions (cookies / tooltips)
    for (const pre of playbook.preconditions) {
      const loc = await resolveFirstWorkingLocator(
        page,
        pre.locators,
        vars,
        pre.timeoutMs ?? 1500,
      );
      if (loc) {
        await loc.click().catch(() => {});
        await page.waitForTimeout(300);
      } else if (!pre.optional) {
        throw new ScraperAdapterError(
          "SELECTOR_DRIFT",
          playbook.program,
          pre.id,
          `Pre-condicao obrigatoria falhou: ${pre.description}`,
          { pageUrl: page.url() },
        );
      }
    }

    // 2. Batch steps (zero DOM pause unless a step actually breaks -> trigger self-healing)
    let activePage = page;
    const popupPromise = playbook.opensResultsInPopup
      ? page.context().waitForEvent("page", { timeout: 12_000 }).catch(() => null)
      : Promise.resolve(null);

    for (let i = 0; i < playbook.batchSteps.length; i += 1) {
      const step = playbook.batchSteps[i];
      const ok = await executeSingleStep(activePage, step, vars);
      if (ok || step.optional) continue;

      // Failure detected -> classify guard before attempting selector healing
      const guard = await detectGuardFailure(activePage, playbook.guards);
      if (guard) {
        const artifact = await recordDriftArtifact(
          playbook.program,
          step.id,
          guard.kind,
          activePage,
          guard.reason,
          false,
        );
        throw new ScraperAdapterError(guard.kind, playbook.program, step.id, guard.reason, {
          pageUrl: activePage.url(),
          ...artifact,
        });
      }

      // Trigger adaptive DOM inspection and self-healing for this broken step
      const candidates = await collectDomCandidates(activePage);
      const healedLocator = findHealedLocator(step, candidates);

      if (healedLocator) {
        const healedStep = applyHealedLocatorToStep(step, healedLocator);
        const retryOk = await executeSingleStep(activePage, healedStep, vars);
        if (retryOk) {
          if (healedStep !== step) {
            const updatedSteps = [...playbook.batchSteps];
            updatedSteps[i] = healedStep;
            playbook = await savePlaybook({ ...playbook, batchSteps: updatedSteps }, true);
            healedPlaybook = true;
            await recordDriftArtifact(
              playbook.program,
              step.id,
              "SELECTOR_DRIFT",
              activePage,
              `Auto-corrigido com locator ${JSON.stringify(healedLocator)}`,
              true,
              candidates,
            );
          }
          continue;
        }
      }

      const artifact = await recordDriftArtifact(
        playbook.program,
        step.id,
        "SELECTOR_DRIFT",
        activePage,
        `Falha no passo '${step.id}' (${step.description})`,
        false,
        candidates,
      );
      throw new ScraperAdapterError(
        "SELECTOR_DRIFT",
        playbook.program,
        step.id,
        `Mudanca de layout detectada no passo '${step.id}': ${step.description}`,
        { pageUrl: activePage.url(), ...artifact },
      );
    }

    const popupPage = await popupPromise;
    if (popupPage) {
      attachInterceptors(popupPage);
      activePage = popupPage;
      await activePage.waitForLoadState("domcontentloaded").catch(() => {});
      await activePage.waitForTimeout(4000);
    } else {
      await activePage.waitForTimeout(4000);
    }

    const finalGuard = await detectGuardFailure(activePage, playbook.guards);
    if (finalGuard) {
      throw new ScraperAdapterError(
        finalGuard.kind,
        playbook.program,
        "post-submit-guard",
        finalGuard.reason,
        { pageUrl: activePage.url() },
      );
    }

    return {
      finalPage: activePage,
      capturedPayloads,
      healedPlaybook,
      playbook,
    };
  }
}
