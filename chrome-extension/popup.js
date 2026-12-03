const DEFAULT_CONFIG = {
  enabled: true,
  apiBaseUrl: "https://milhas.hubagy.com",
  adminToken: "",
  intervalMinutes: 5,
  activePrograms: ["SMILES", "TUDOAZUL", "LATAM_PASS"],
  outboundOffsetDays: 14,
  stayDays: 7,
};

function statusBadgeClass(status) {
  if (status === "OK") return "badge-ok";
  if (status === "EMPTY") return "badge-muted";
  return "badge-err";
}

function renderStatus(status) {
  const summaryEl = document.getElementById("statusSummary");
  const logsEl = document.getElementById("logsContainer");

  const runningText = status?.isRunning ? "Executando coleta..." : (status?.lastSummary || "Pronto");
  const total = status?.totalCollected ?? 0;
  summaryEl.textContent = `${runningText} | Total salvo na sessao: ${total}`;

  logsEl.innerHTML = "";
  const logs = status?.recentLogs || [];
  if (logs.length === 0) {
    const empty = document.createElement("div");
    empty.className = "badge-muted";
    empty.textContent = "Nenhuma execucao registrada ainda.";
    logsEl.appendChild(empty);
    return;
  }

  for (const item of logs.slice(0, 12)) {
    const row = document.createElement("div");
    row.className = "log-item";
    const time = item.timestamp ? new Date(item.timestamp).toLocaleTimeString("pt-BR") : "--:--";
    const badge = document.createElement("strong");
    badge.className = statusBadgeClass(item.status);
    badge.textContent = `[${time}] ${item.program} ${item.route}: `;
    row.appendChild(badge);
    row.appendChild(document.createTextNode(item.message || item.status));
    logsEl.appendChild(row);
  }
}

async function loadState() {
  const stored = await chrome.storage.local.get(["config", "status"]);
  const config = { ...DEFAULT_CONFIG, ...(stored.config || {}) };

  document.getElementById("enabled").checked = Boolean(config.enabled);
  document.getElementById("apiBaseUrl").value = config.apiBaseUrl;
  document.getElementById("adminToken").value = config.adminToken;
  document.getElementById("intervalMinutes").value = String(config.intervalMinutes);

  for (const checkbox of document.querySelectorAll('input[name="program"]')) {
    checkbox.checked = config.activePrograms.includes(checkbox.value);
  }

  renderStatus(stored.status);
}

async function saveConfig() {
  const activePrograms = Array.from(document.querySelectorAll('input[name="program"]:checked')).map(
    (el) => el.value,
  );
  const config = {
    enabled: document.getElementById("enabled").checked,
    apiBaseUrl: document.getElementById("apiBaseUrl").value.trim() || DEFAULT_CONFIG.apiBaseUrl,
    adminToken: document.getElementById("adminToken").value.trim(),
    intervalMinutes: Math.max(1, Number(document.getElementById("intervalMinutes").value) || 5),
    activePrograms: activePrograms.length > 0 ? activePrograms : ["SMILES"],
    outboundOffsetDays: 14,
    stayDays: 7,
  };

  await chrome.storage.local.set({ config });
  await chrome.runtime.sendMessage({ type: "SYNC_ALARM", config });
  document.getElementById("statusSummary").textContent = "Configuracao salva e alarme atualizado.";
}

document.getElementById("saveBtn").addEventListener("click", () => {
  void saveConfig();
});

document.getElementById("runNowBtn").addEventListener("click", async () => {
  await saveConfig();
  document.getElementById("statusSummary").textContent = "Disparando coleta em segundo plano...";
  await chrome.runtime.sendMessage({ type: "RUN_NOW" });
  await loadState();
});

chrome.storage.onChanged.addListener((changes) => {
  if (changes.status) {
    renderStatus(changes.status.newValue);
  }
});

void loadState();
