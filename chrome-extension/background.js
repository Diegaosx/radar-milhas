import {
  buildProgramJobs,
  buildSampleDates,
  detectPageState,
  parseMilesCandidates,
  selectNextJob,
} from "./parsers.js";

const ALARM_NAME = "radar-milhas-auto-collect";

const DEFAULT_CONFIG = {
  enabled: true,
  apiBaseUrl: "https://milhas.hubagy.com",
  adminToken: "",
  intervalMinutes: 5,
  activePrograms: ["SMILES", "TUDOAZUL", "LATAM_PASS"],
  outboundOffsetDays: 14,
  stayDays: 7,
};

let cycleRunning = false;

async function getConfig() {
  const stored = await chrome.storage.local.get(["config"]);
  return { ...DEFAULT_CONFIG, ...(stored.config || {}) };
}

async function saveStatus(patch) {
  const stored = await chrome.storage.local.get(["status"]);
  const current = stored.status || {
    isRunning: false,
    lastRunAt: null,
    lastSummary: "Aguardando primeira execucao",
    totalCollected: 0,
    recentLogs: [],
  };
  await chrome.storage.local.set({ status: { ...current, ...patch } });
}

async function appendLog(entry) {
  const stored = await chrome.storage.local.get(["status"]);
  const current = stored.status || {
    isRunning: false,
    lastRunAt: null,
    lastSummary: "",
    totalCollected: 0,
    recentLogs: [],
  };
  const recentLogs = [entry, ...(current.recentLogs || [])].slice(0, 25);
  await chrome.storage.local.set({
    status: {
      ...current,
      lastRunAt: entry.timestamp,
      lastSummary: `${entry.program} ${entry.route}: ${entry.message}`,
      totalCollected: (current.totalCollected || 0) + (entry.savedCount || 0),
      recentLogs,
    },
  });
}

export async function syncAlarm(configOverride = null) {
  const config = configOverride || (await getConfig());
  await chrome.alarms.clear(ALARM_NAME);
  if (config.enabled) {
    const minutes = Math.max(1, Number(config.intervalMinutes) || 5);
    chrome.alarms.create(ALARM_NAME, { periodInMinutes: minutes });
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function extractTabSnapshot(tabId) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => ({
      title: document.title || "",
      url: location.href || "",
      text: document.body?.innerText || "",
    }),
  });
  return results?.[0]?.result || { title: "", url: "", text: "" };
}

async function collectSinglePage(program, url, timeoutMs = 26000) {
  const tab = await chrome.tabs.create({ url, active: false });
  const deadline = Date.now() + timeoutMs;

  try {
    await sleep(3000);
    let lastSnapshot = { title: "", url: "", text: "" };

    while (Date.now() < deadline) {
      try {
        lastSnapshot = await extractTabSnapshot(tab.id);
        const state = detectPageState(program, lastSnapshot.text, lastSnapshot.title, lastSnapshot.url);
        if (state.status !== "LOADING") {
          return { state, snapshot: lastSnapshot };
        }
      } catch {
        // Tab still initializing before document_idle
      }
      await sleep(1500);
    }

    return {
      state: detectPageState(program, lastSnapshot.text, lastSnapshot.title, lastSnapshot.url),
      snapshot: lastSnapshot,
    };
  } finally {
    if (tab?.id) {
      await chrome.tabs.remove(tab.id).catch(() => {});
    }
  }
}

async function fetchActiveRoutes(apiBaseUrl) {
  const base = apiBaseUrl.replace(/\/+$/, "");
  const res = await fetch(`${base}/routes?active=true`);
  if (!res.ok) {
    throw new Error(`Falha ao listar rotas (${res.status})`);
  }
  return res.json();
}

async function submitCandidates(config, payload) {
  const base = config.apiBaseUrl.replace(/\/+$/, "");
  const res = await fetch(`${base}/oferta-voos/collect`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.adminToken}`,
    },
    body: JSON.stringify(payload),
  });

  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body?.message || body?.error || `HTTP ${res.status}`);
  }
  return body;
}

export async function runNextCollectionCycle(trigger = "alarm") {
  if (cycleRunning) {
    return { ok: false, reason: "already-running" };
  }
  cycleRunning = true;
  await saveStatus({ isRunning: true });

  try {
    const config = await getConfig();
    if (!config.enabled && trigger === "alarm") {
      return { ok: false, reason: "disabled" };
    }
    if (!config.adminToken || !config.adminToken.trim()) {
      await appendLog({
        timestamp: new Date().toISOString(),
        program: "-",
        route: "-",
        status: "MISSING_TOKEN",
        savedCount: 0,
        message: "Token Admin nao configurado no popup da extensao.",
      });
      return { ok: false, reason: "missing-token" };
    }

    const routes = await fetchActiveRoutes(config.apiBaseUrl);
    const storedCursor = await chrome.storage.local.get(["queueCursor"]);
    const cursorIndex = Number(storedCursor.queueCursor || 0);
    const selection = selectNextJob(routes, cursorIndex, config.activePrograms);

    if (!selection) {
      await appendLog({
        timestamp: new Date().toISOString(),
        program: "-",
        route: "-",
        status: "NO_ROUTES",
        savedCount: 0,
        message: "Nenhuma rota ativa encontrada.",
      });
      return { ok: false, reason: "no-routes" };
    }

    await chrome.storage.local.set({ queueCursor: selection.nextCursor });

    const { route, program } = selection;
    const dates = buildSampleDates(new Date(), config.outboundOffsetDays, config.stayDays);
    const jobs = buildProgramJobs(program, route, dates);
    const allCandidates = [];
    let blockedReason = null;

    for (const job of jobs) {
      const { state, snapshot } = await collectSinglePage(program, job.url);
      if (state.status === "BLOCKED") {
        blockedReason = state.reason;
        break;
      }
      if (state.status === "READY") {
        const parsed = parseMilesCandidates(program, snapshot.text, {
          direction: job.direction === "INBOUND" ? "INBOUND" : "OUTBOUND",
          defaultTravelDate: job.defaultTravelDate,
          outboundDate: dates.outboundDate,
          inboundDate: dates.inboundDate,
        });
        allCandidates.push(...parsed);
      }
    }

    const routeLabel = `${route.originIata}->${route.destinationIata}`;
    if (blockedReason) {
      await appendLog({
        timestamp: new Date().toISOString(),
        program,
        route: routeLabel,
        status: "BLOCKED",
        savedCount: 0,
        message: `Bloqueio/Login detectado (${blockedReason})`,
      });
      return { ok: false, reason: blockedReason };
    }

    if (allCandidates.length === 0) {
      await appendLog({
        timestamp: new Date().toISOString(),
        program,
        route: routeLabel,
        status: "EMPTY",
        savedCount: 0,
        message: "Nenhum voo em milhas encontrado para as datas amostradas.",
      });
      return { ok: true, savedCount: 0 };
    }

    const result = await submitCandidates(config, {
      program,
      originIata: route.originIata,
      destinationIata: route.destinationIata,
      outboundDate: dates.outboundDate,
      inboundDate: dates.inboundDate,
      cabin: route.cabin === "EXECUTIVA" ? "EXECUTIVA" : "ECONOMICA",
      candidates: allCandidates,
    });

    const savedCount = result?.collectedCount ?? result?.savedCount ?? allCandidates.length;
    await appendLog({
      timestamp: new Date().toISOString(),
      program,
      route: routeLabel,
      status: "OK",
      savedCount,
      message: `${savedCount} tarifas coletadas (${dates.outboundDate} / ${dates.inboundDate}).`,
    });
    return { ok: true, savedCount };
  } catch (error) {
    await appendLog({
      timestamp: new Date().toISOString(),
      program: "-",
      route: "-",
      status: "ERROR",
      savedCount: 0,
      message: error instanceof Error ? error.message : String(error),
    });
    return { ok: false, reason: "error" };
  } finally {
    cycleRunning = false;
    await saveStatus({ isRunning: false });
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void syncAlarm();
});

chrome.runtime.onStartup.addListener(() => {
  void syncAlarm();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) {
    void runNextCollectionCycle("alarm");
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "SYNC_ALARM") {
    syncAlarm(message.config)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message?.type === "RUN_NOW") {
    runNextCollectionCycle("manual")
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  return false;
});
