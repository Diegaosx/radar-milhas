# Radar Milhas

Motor próprio de coleta periódica, série histórica em PostgreSQL, detecção de tarifas promocionais e disparo cadenciado de ofertas para grupos (Smiles, TudoAzul, LATAM Pass e fallback opcional via EconoMilha).

## Arquitetura

- **Playbooks estruturais em lote (`playbooks/*.json`):** executam o fluxo completo de busca via Playwright sem pausas entre cliques e com interceptação das respostas JSON de rede.
- **Self-healing sob demanda (`src/engine/`):** apenas quando ocorre quebra por mudança de layout (`SELECTOR_DRIFT`), captura DOM/screenshot em `.artifacts/drift/`, aplica correção heurística de locator e registra evento em `SelectorDriftEvent`.
- **Circuit Breaker por companhia (`src/services/scheduler.ts`):** se um portal exigir re-login (`AUTH_REQUIRED`) ou barrar por anti-bot (`ANTI_BOT_GATE`), abre o circuito apenas para aquele programa e mantém os demais ativos junto à base histórica.
- **Série histórica + Compressão de datas (`src/services/deal-detector.ts`, `date-ranges.ts`):** armazena snapshots diários em `FareSnapshot`, detecta pisos promocionais vs. meta ou média de 30 dias, agrupa datas por `Mes/AA` e formata a mensagem pronta com cálculo de milheiro (`src/services/whatsapp-formatter.ts`).

## Setup rápido (Docker + PostgreSQL)

```bash
cp .env.example .env
docker compose up -d postgres
npm install
npx prisma generate
npx prisma db push
npm run db:seed
npm run build
npm start
```

## Endpoints principais

- `GET /health`
- `GET /programs` | `PATCH /programs/:program` (ajustar valor do milheiro ou resetar circuit breaker)
- `GET /routes` | `POST /routes` (cadastrar novas rotas regionais/internacionais)
- `GET /history/:routeId`
- `GET /deals` | `POST /deals/:id/mark-sent` | `POST /deals/detect` | `POST /deals/publish-next`
- `GET /playbooks` | `GET /drift-events`
- `POST /scans/run`
