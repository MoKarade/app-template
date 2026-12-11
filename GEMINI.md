# GEMINI.md — __APP_NAME__ (`__APP_ID__`)

## Purpose
Unified Hubperso ecosystem application factory (`app-template` v2) targeting master project `ecosystem-hubperso`:
- **Frontend**: React 19 + TypeScript (`strict: true`) + Vite 8 + Tailwind 4 + Zod 4, hosted on Firebase Hosting (`__APP_HOSTING_SITE__` / `https://__APP_DOMAIN__`).
- **Database**: Named Cloud Firestore database `__APP_ID__` (`nam5`), default-deny security rules (`firestore.__APP_ID__.rules`) requiring verified `OWNER_UID` + server timestamps + anti-`apiKeys`.
- **Backend / MCP Proxy**: Cloud Run Node 24-alpine non-root service (`__APP_ID__-proxy` in `us-central1`) with zero runtime npm dependencies, vendoring `mcp-core` from `ecosystem-core`.

## Architecture Boundaries
- `src/domain/` (`types.ts`, `overview.ts`, `mutations.ts`): Pure TypeScript + Zod 4 ONLY. **Zero** React, **zero** DOM, **zero** `window`/`localStorage`, **zero** network. Bundled by `cloudrun/proxy/build-engines.mjs` so browser and Cloud Run MCP share identical domain rules.
- `src/services/`: Firebase Auth + App Check + named DB (`VITE_FIRESTORE_DB_ID`), `json_v1` 800 KB packer + monthly sharding (`{collection}Months/{AAAA-MM}`), `/api/ai/generate` proxy client, `/api/bridges/*` ecosystem-bus client.
- `src/store/` & `src/components/`: External store + sober `AuthGate`, `FreshnessBanner`, responsive Tailwind 4 layout.
- `cloudrun/proxy/`: `server.mjs`, `mcp-core.mjs`, `app-mcp.mjs` exposing 3 composite MCP tools (`__APP_ID___overview`, `__APP_ID___query`, `__APP_ID___manage`) with OCC, `dryRun -> confirmToken`, `[__APP_NAME__] ÉCRIT.` confirmation, OAuth 2.1 Gemini (`oauthReplay`), shared `MCP_TOKEN`, and fail-closed `aiSpendGuard` (`__APP_CAP_CAD__` CAD/mo cap).
- **Unified MCP Gateway Inclusion**: Every new app MUST share the single `MCP_TOKEN` and register itself in `databases/ecosystem-bus/documents/mcpRegistry/{id}` (`appId`, `name`, `mcpUrl: https://__APP_DOMAIN__/api/mcp`, `overviewTool: __APP_ID___overview`, `enabled: true`) so `https://mcp.hubperso.com/api/mcp` discovers and serves its tools automatically in Gemini.

## Non-Negotiable Rules
1. **No Fake Data**: Initial/empty states MUST remain empty/null (`items: []`, `dataAsOf: null`, `quality: null`). Never invent synthetic records or metrics.
2. **Zero Secrets / Zero PII**: Never commit `AIzaSy...`, tokens, private keys, personal emails, or real UIDs. Never call `generativelanguage.googleapis.com` from the browser.
3. **Zero Runtime Proxy Dependencies**: `cloudrun/proxy/` runs on `node:24-alpine` using only `node:*` built-ins + vendored `mcp-core/` + `dist/engines.mjs`.
4. **Full Verification Gate**:
   `node cloudrun/proxy/build-engines.mjs && npm run typecheck && npm run lint && npm run knip && npm run depcruise && npx vitest run --coverage && npm run build`
