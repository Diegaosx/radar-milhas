import { prisma } from "../db/prisma.js";
import { verifyAndHealRoutine } from "../services/routine-verifier.js";

/**
 * Aggregates live PostgreSQL data for the Radar Milhas operational dashboard.
 */
export async function getDashboardSummary() {
  const since24h = new Date(Date.now() - 24 * 3_600_000);

  const [routes, programs, snapshots, deals, drifts, routine] = await Promise.all([
    prisma.monitoredRoute.findMany({
      where: { active: true },
      orderBy: [{ priority: "asc" }, { region: "asc" }, { destinationCity: "asc" }],
    }),
    prisma.programConfig.findMany({ orderBy: { program: "asc" } }),
    prisma.fareSnapshot.findMany({
      where: { scrapedAt: { gte: since24h } },
      include: { route: true },
      orderBy: [{ scrapedAt: "desc" }],
      take: 250,
    }),
    prisma.dealAlert.findMany({
      include: { route: true },
      orderBy: { createdAt: "desc" },
      take: 30,
    }),
    prisma.selectorDriftEvent.findMany({
      where: { createdAt: { gte: since24h } },
      orderBy: { createdAt: "desc" },
      take: 25,
    }),
    verifyAndHealRoutine({ live: false }),
  ]);

  const milheiroByProgram = new Map(
    programs.map((p) => [p.program, Number(p.milheiroBrl)]),
  );

  const bestByRegion = new Map<
    string,
    {
      region: string;
      route: string;
      destinationCity: string;
      program: string;
      airline: string;
      travelDate: string;
      flightCode: string | null;
      miles: number;
      taxesBrl: number | null;
      stops: number | null;
      estimatedBrl: number;
      scrapedAt: string;
    }
  >();

  for (const s of snapshots) {
    const region = s.route.region;
    const milheiro = milheiroByProgram.get(s.program) ?? 18;
    const taxes = s.taxesBrl !== null ? Number(s.taxesBrl) : null;
    const est = Number(((s.miles / 1000) * milheiro + (taxes ?? 0)).toFixed(2));
    const current = bestByRegion.get(region);

    if (!current || s.miles < current.miles) {
      bestByRegion.set(region, {
        region,
        route: `${s.route.originIata} -> ${s.route.destinationIata}`,
        destinationCity: s.route.destinationCity,
        program: s.program,
        airline: s.airline,
        travelDate: s.travelDate.toISOString().slice(0, 10),
        flightCode: s.flightCode,
        miles: s.miles,
        taxesBrl: taxes,
        stops: s.stops,
        estimatedBrl: est,
        scrapedAt: s.scrapedAt.toISOString(),
      });
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    routine,
    bestByRegion: Array.from(bestByRegion.values()),
    programs: programs.map((p) => ({
      program: p.program,
      displayName: p.displayName,
      airlineName: p.airlineName,
      milheiroBrl: Number(p.milheiroBrl),
      enabled: p.enabled,
      failureCount: p.failureCount,
      circuitOpenUntil: p.circuitOpenUntil,
      lastSuccessAt: p.lastSuccessAt,
      lastError: p.lastError,
    })),
    routes: routes.map((r) => ({
      id: r.id,
      route: `${r.originIata} -> ${r.destinationIata}`,
      originCity: r.originCity,
      destinationCity: r.destinationCity,
      region: r.region,
      cabin: r.cabin,
      priority: r.priority,
      maxTargetOutboundMiles: r.maxTargetOutboundMiles,
      lastScannedAt: r.lastScannedAt,
    })),
    snapshots: snapshots.map((s) => {
      const milheiro = milheiroByProgram.get(s.program) ?? 18;
      const taxes = s.taxesBrl !== null ? Number(s.taxesBrl) : null;
      return {
        id: s.id,
        region: s.route.region,
        route: `${s.route.originIata} -> ${s.route.destinationIata}`,
        destinationCity: s.route.destinationCity,
        program: s.program,
        airline: s.airline,
        cabin: s.cabin,
        direction: s.direction,
        travelDate: s.travelDate.toISOString().slice(0, 10),
        flightCode: s.flightCode,
        miles: s.miles,
        taxesBrl: taxes,
        stops: s.stops,
        estimatedBrl: Number(((s.miles / 1000) * milheiro + (taxes ?? 0)).toFixed(2)),
        sourceMode: s.sourceMode,
        scrapedAt: s.scrapedAt.toISOString(),
      };
    }),
    deals,
    drifts,
  };
}

/**
 * Renders the self-contained Radar Milhas monitoring UI served at GET /.
 */
export function renderDashboardHtml(): string {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Radar Milhas | Painel de Coletas e Monitoramento</title>
  <style>
    :root {
      --bg: #0b1120;
      --panel: #111a2e;
      --panel-2: #17233c;
      --border: #253454;
      --text: #e2e8f0;
      --muted: #94a3b8;
      --accent: #38bdf8;
      --ok: #22c55e;
      --warn: #f59e0b;
      --bad: #ef4444;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.45;
    }
    .wrap { max-width: 1240px; margin: 0 auto; padding: 24px 18px 56px; }
    header {
      display: flex; flex-wrap: wrap; gap: 14px; align-items: center; justify-content: space-between;
      margin-bottom: 22px; padding-bottom: 16px; border-bottom: 1px solid var(--border);
    }
    h1 { font-size: 22px; margin: 0; letter-spacing: -0.02em; }
    .sub { color: var(--muted); font-size: 13px; margin-top: 4px; }
    .actions { display: flex; gap: 10px; flex-wrap: wrap; }
    button {
      background: var(--panel-2); color: var(--text); border: 1px solid var(--border);
      border-radius: 8px; padding: 9px 14px; font-size: 13px; font-weight: 600; cursor: pointer;
    }
    button.primary { background: #0284c7; border-color: #0369a1; color: #fff; }
    button:disabled { opacity: 0.6; cursor: wait; }
    .kpis {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 12px;
      margin-bottom: 22px;
    }
    .card {
      background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px;
    }
    .kpi-label { font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
    .kpi-val { font-size: 24px; font-weight: 700; margin-top: 6px; }
    .section { margin-bottom: 24px; }
    .section-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 10px; flex-wrap: wrap; }
    h2 { font-size: 16px; margin: 0; }
    .pills { display: flex; gap: 6px; flex-wrap: wrap; }
    .pill {
      padding: 6px 11px; border-radius: 999px; font-size: 12px; font-weight: 600;
      background: var(--panel); border: 1px solid var(--border); color: var(--muted); cursor: pointer;
    }
    .pill.active { background: #0284c7; border-color: #0284c7; color: #fff; }
    .region-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; }
    .region-card { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 14px; }
    .badge {
      display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600;
      background: var(--panel-2); color: var(--accent); border: 1px solid var(--border);
    }
    .badge.ok { color: var(--ok); }
    .badge.warn { color: var(--warn); }
    .badge.bad { color: var(--bad); }
    table { width: 100%; border-collapse: collapse; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; overflow: hidden; }
    th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid var(--border); font-size: 13px; }
    th { background: var(--panel-2); color: var(--muted); font-weight: 600; font-size: 12px; text-transform: uppercase; }
    tr:last-child td { border-bottom: none; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .empty { color: var(--muted); padding: 18px; text-align: center; font-size: 13px; }
    #actionStatus { font-size: 13px; color: var(--accent); margin-bottom: 14px; min-height: 18px; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>Radar Milhas — Painel de Coletas</h1>
        <div class="sub" id="lastUpdated">Carregando dados do PostgreSQL...</div>
      </div>
      <div class="actions">
        <button id="btnRefresh" onclick="loadData()">Atualizar painel</button>
        <button id="btnVerify" class="primary" onclick="runVerify()">Verificar rotina (Auto-Cura)</button>
      </div>
    </header>

    <div id="actionStatus"></div>

    <div class="kpis" id="kpis"></div>

    <div class="section">
      <div class="section-head">
        <h2>Menor tarifa coletada por regiao (24h)</h2>
      </div>
      <div class="region-grid" id="regionCards"></div>
    </div>

    <div class="section">
      <div class="section-head">
        <h2>Ultimos voos coletados</h2>
        <div class="pills" id="regionPills"></div>
      </div>
      <div style="overflow-x:auto">
        <table>
          <thead>
            <tr>
              <th>Regiao</th>
              <th>Rota</th>
              <th>Programa</th>
              <th>Data</th>
              <th>Voo / Horario</th>
              <th>Milhas</th>
              <th>Taxas</th>
              <th>Total Est.</th>
              <th>Paradas</th>
              <th>Coletado em</th>
            </tr>
          </thead>
          <tbody id="snapshotsBody"></tbody>
        </table>
      </div>
    </div>

    <div class="section">
      <div class="section-head">
        <h2>Programas monitorados e Circuit Breakers</h2>
      </div>
      <div style="overflow-x:auto">
        <table>
          <thead>
            <tr>
              <th>Programa</th>
              <th>Milheiro (BRL)</th>
              <th>Status</th>
              <th>Falhas</th>
              <th>Ultimo Sucesso</th>
              <th>Ultimo Erro</th>
            </tr>
          </thead>
          <tbody id="programsBody"></tbody>
        </table>
      </div>
    </div>
  </div>

  <script>
    const REGION_LABELS = {
      ALL: 'Todas',
      NORTE: 'Norte',
      NORDESTE: 'Nordeste',
      CENTRO_OESTE: 'Centro-Oeste',
      SUDESTE: 'Sudeste',
      SUL: 'Sul',
      INTERNACIONAL: 'Internacional'
    };

    let currentData = null;
    let selectedRegion = 'ALL';

    function esc(val) {
      return String(val ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function fmtMiles(n) {
      return Number(n).toLocaleString('pt-BR');
    }

    function fmtBrl(n) {
      if (n === null || n === undefined) return '-';
      return 'R$ ' + Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    function fmtTime(iso) {
      if (!iso) return '-';
      return new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
    }

    function render() {
      if (!currentData) return;
      const d = currentData;
      const r = d.routine;
      document.getElementById('lastUpdated').textContent =
        'Ultima atualizacao: ' + fmtTime(d.generatedAt) + ' (Horario de Brasilia)';

      const statusClass = r.ok ? 'ok' : 'bad';
      document.getElementById('kpis').innerHTML = [
        { label: 'Rotas Ativas', val: r.activeRoutesCount },
        { label: 'Tarifas (24h)', val: r.snapshotsLast24h },
        { label: 'Ofertas Detectadas', val: d.deals.length },
        { label: 'Drifts Abertos', val: r.unresolvedDriftsCount },
        { label: 'Status da Rotina', val: '<span class="badge ' + statusClass + '">' + esc(r.status) + '</span>' }
      ].map(k => '<div class="card"><div class="kpi-label">' + k.label + '</div><div class="kpi-val">' + k.val + '</div></div>').join('');

      const regionOrder = ['NORTE', 'NORDESTE', 'CENTRO_OESTE', 'SUDESTE', 'SUL', 'INTERNACIONAL'];
      const mapBest = new Map(d.bestByRegion.map(item => [item.region, item]));
      document.getElementById('regionCards').innerHTML = regionOrder.map(reg => {
        const item = mapBest.get(reg);
        if (!item) {
          return '<div class="region-card"><span class="badge">' + esc(REGION_LABELS[reg] || reg) + '</span><div class="empty">Sem coleta nas ultimas 24h</div></div>';
        }
        return '<div class="region-card">' +
          '<div style="display:flex;justify-content:space-between;align-items:center">' +
            '<span class="badge ok">' + esc(REGION_LABELS[reg] || reg) + '</span>' +
            '<span class="mono" style="font-size:12px;color:var(--muted)">' + esc(item.travelDate) + '</span>' +
          '</div>' +
          '<div style="font-size:16px;font-weight:700;margin-top:8px">' + esc(item.route) + ' (' + esc(item.destinationCity) + ')</div>' +
          '<div style="font-size:20px;font-weight:700;color:var(--accent);margin-top:4px">' + fmtMiles(item.miles) + ' milhas</div>' +
          '<div class="sub">' + esc(item.program) + ' • ' + esc(item.flightCode || '-') + ' • Taxas ' + fmtBrl(item.taxesBrl) + ' • Est. ' + fmtBrl(item.estimatedBrl) + '</div>' +
        '</div>';
      }).join('');

      document.getElementById('regionPills').innerHTML = ['ALL', ...regionOrder].map(reg =>
        '<button class="pill ' + (selectedRegion === reg ? 'active' : '') + '" onclick="setRegion(\\'' + reg + '\\')">' +
          esc(REGION_LABELS[reg] || reg) +
        '</button>'
      ).join('');

      const rows = d.snapshots.filter(s => selectedRegion === 'ALL' || s.region === selectedRegion).slice(0, 60);
      document.getElementById('snapshotsBody').innerHTML = rows.length
        ? rows.map(s => '<tr>' +
            '<td><span class="badge">' + esc(REGION_LABELS[s.region] || s.region) + '</span></td>' +
            '<td class="mono">' + esc(s.route) + ' <span class="sub">(' + esc(s.destinationCity) + ')</span></td>' +
            '<td>' + esc(s.program) + '</td>' +
            '<td class="mono">' + esc(s.travelDate) + '</td>' +
            '<td class="mono">' + esc(s.flightCode || '-') + '</td>' +
            '<td><strong>' + fmtMiles(s.miles) + '</strong></td>' +
            '<td>' + fmtBrl(s.taxesBrl) + '</td>' +
            '<td>' + fmtBrl(s.estimatedBrl) + '</td>' +
            '<td>' + (s.stops === 0 ? 'Direto' : (s.stops ?? '-')) + '</td>' +
            '<td class="sub">' + fmtTime(s.scrapedAt) + '</td>' +
          '</tr>').join('')
        : '<tr><td colspan="10" class="empty">Nenhum snapshot para este filtro.</td></tr>';

      document.getElementById('programsBody').innerHTML = d.programs.map(p => {
        const badge = p.circuitOpenUntil
          ? '<span class="badge bad">Circuito Aberto</span>'
          : (p.enabled ? '<span class="badge ok">Ativo</span>' : '<span class="badge warn">Pausado</span>');
        return '<tr>' +
          '<td><strong>' + esc(p.displayName) + '</strong> <span class="sub">(' + esc(p.program) + ')</span></td>' +
          '<td>' + fmtBrl(p.milheiroBrl) + '</td>' +
          '<td>' + badge + '</td>' +
          '<td>' + esc(p.failureCount) + '</td>' +
          '<td class="sub">' + fmtTime(p.lastSuccessAt) + '</td>' +
          '<td class="sub">' + esc(p.lastError || '-') + '</td>' +
        '</tr>';
      }).join('');
    }

    function setRegion(reg) {
      selectedRegion = reg;
      render();
    }

    async function loadData() {
      const btn = document.getElementById('btnRefresh');
      btn.disabled = true;
      try {
        const res = await fetch('/dashboard/summary');
        currentData = await res.json();
        render();
      } catch (err) {
        document.getElementById('actionStatus').textContent = 'Erro ao carregar dados: ' + err.message;
      } finally {
        btn.disabled = false;
      }
    }

    async function runVerify() {
      const btn = document.getElementById('btnVerify');
      const status = document.getElementById('actionStatus');
      btn.disabled = true;
      status.textContent = 'Executando verificacao da rotina e auto-cura...';
      try {
        const res = await fetch('/verify/routine', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ live: false })
        });
        const data = await res.json();
        status.textContent = 'Verificacao concluida: status=' + data.status + ' | rotasAtivas=' + data.activeRoutesCount + ' | driftsAbertos=' + data.unresolvedDriftsCount;
        await loadData();
      } catch (err) {
        status.textContent = 'Falha na verificacao: ' + err.message;
      } finally {
        btn.disabled = false;
      }
    }

    loadData();
  </script>
</body>
</html>`;
}
