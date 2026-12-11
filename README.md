# app-template (v2 — Unified Ecosystem Factory)

One-command application factory for the unified Hubperso ecosystem (`ecosystem-hubperso`).

## Stack
- **Frontend**: React 19, TypeScript (`strict: true`), Vite 8, Tailwind CSS 4, Zod 4
- **Firebase**: Named Firestore DB (`VITE_FIRESTORE_DB_ID`), Auth (`email_verified`), App Check, Firebase Hosting rewrites
- **Cloud Run Proxy**: Node 24-alpine (non-root), zero runtime npm deps, vendored `mcp-core`, OAuth 2.1 (DCR + PKCE S256 + `oauthReplay`), `aiSpendGuard`, cross-app bridges, 3 composite MCP tools (`<app>_overview`, `<app>_query`, `<app>_manage`)
- **Quality Gates**: Vitest 5 (`>90%` V8 coverage), Playwright, ESLint, Knip, Dependency-cruiser, PII/Secrets & No-Fake-Data guards

## Create a New App (1-Command Bootstrap)
```bash
npm run bootstrap -- --id=monapp --name="Mon App" --domain=monapp.hubperso.com --prefix=ma --cap-cad=2
```
Optional flags:
- `--target-dir=/path/to/monapp` (defaults to `../<id>`)
- `--hosting-site=<site>` (defaults to `<id>-hub`)
- `--owner-uid=<uid>` (defaults to `__OWNER_UID__`)
- `--provision-gcp` (runs idempotent `gcloud --quiet` / `firebase` provisioning)

## Verification Gate
```bash
npm install
node cloudrun/proxy/build-engines.mjs
npm run typecheck
npm run lint
npm run knip
npm run depcruise
npx vitest run --coverage
npm run build
```
