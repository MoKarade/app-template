// server.mjs — Zero-runtime-dependency Node 24 Cloud Run proxy for MCP, AI Spend Guard, and ecosystem bridges.
import { pathToFileURL } from 'node:url';
import {
  createEcosystemBridge,
  createMcpHandler,
  errorResponse,
  firestoreClient,
  handleAiGenerate,
  jsonResponse,
  startMcpHttpServer,
  verifyFirebaseOwnerJwt,
} from './mcp-core.mjs';
import { createAppMcpCallTool, createAppMcpTools } from './app-mcp.mjs';

export function resolveRuntimeConfig(env = process.env, overrides = {}) {
  const appId = String(overrides.appId ?? env.APP_ID ?? '__APP_ID__').trim().toLowerCase() || 'app';
  const appName = String(overrides.appName ?? env.APP_NAME ?? '__APP_NAME__').trim() || appId;
  const projectId = String(overrides.projectId ?? env.ECOSYSTEM_PROJECT_ID ?? 'ecosystem-hubperso').trim();
  const dbId = String(overrides.dbId ?? env.FIRESTORE_DB_ID ?? appId).trim() || appId;
  const tokenPrefix = String(overrides.tokenPrefix ?? env.APP_TOKEN_PREFIX ?? '__APP_TOKEN_PREFIX__').trim().toLowerCase() || 'ap';
  const ownerUid = String(overrides.ownerUid ?? env.OWNER_UID ?? '__OWNER_UID__').trim();
  const mcpToken = String(overrides.mcpToken ?? env.MCP_TOKEN ?? '').trim();
  const geminiApiKey = String(overrides.geminiApiKey ?? env.GEMINI_API_KEY ?? '').trim();
  const defaultHost = String(overrides.defaultHost ?? env.APP_DOMAIN ?? '__APP_DOMAIN__').trim();
  const version = String(overrides.version ?? env.APP_VERSION ?? '2.0.0').trim();
  const rawCap = Number(overrides.appCapCad ?? env.APP_CAP_CAD ?? '__APP_CAP_CAD__');
  const appCapCad = Number.isFinite(rawCap) && rawCap > 0 ? rawCap : 2;

  return {
    appId,
    appName,
    projectId,
    dbId,
    tokenPrefix,
    ownerUid,
    mcpToken,
    geminiApiKey,
    defaultHost,
    version,
    appCapCad,
  };
}

/**
 * Builds the Web Request handler for the Cloud Run proxy.
 */
export function createAppProxyHandler(opts = {}) {
  const cfg = resolveRuntimeConfig(process.env, opts);
  const fetchImpl = opts.fetchImpl;
  const now = opts.now ?? Date.now;

  const firestore = opts.firestore ?? firestoreClient(cfg.projectId, cfg.dbId, {
    fetchImpl,
    now,
    staticToken: opts.staticToken,
    metadataUrl: opts.metadataUrl,
  });

  const busFirestore = opts.busFirestore ?? firestore.sibling('ecosystem-bus');
  const bridge = opts.bridge ?? createEcosystemBridge({
    projectId: cfg.projectId,
    selfAppId: cfg.appId,
    firestore,
    busFirestore,
    fetchImpl,
    now,
  });

  const tools = createAppMcpTools({ appId: cfg.appId, appName: cfg.appName });
  const callTool = createAppMcpCallTool({
    appId: cfg.appId,
    appName: cfg.appName,
    ownerUid: cfg.ownerUid,
    firestore,
    bridge,
    engines: opts.engines,
    now,
  });

  const mcpHandler = createMcpHandler({
    appId: cfg.appId,
    appName: cfg.appName,
    version: cfg.version,
    tokenPrefix: cfg.tokenPrefix,
    defaultHost: cfg.defaultHost,
    mcpToken: cfg.mcpToken,
    projectId: cfg.projectId,
    firestore,
    busFirestore,
    replayStore: opts.replayStore,
    fetchImpl,
    now,
    tools,
    callTool,
  });

  async function requireVerifiedOwner(request) {
    const auth = await verifyFirebaseOwnerJwt(request.headers.get('authorization'), {
      projectId: cfg.projectId,
      ownerUid: cfg.ownerUid,
      ownerEmail: opts.ownerEmail,
      certsUrl: opts.certsUrl,
      certsStore: opts.certsStore,
      fetchImpl,
      now,
      signal: request.signal,
    });
    return auth;
  }

  return async function handleAppProxyRequest(request) {
    const { pathname, searchParams } = new URL(request.url);

    if (pathname === '/healthz' || pathname === '/api/health') {
      return jsonResponse({
        ok: true,
        appId: cfg.appId,
        appName: cfg.appName,
        dbId: cfg.dbId,
        version: cfg.version,
        appCapCad: cfg.appCapCad,
      });
    }

    if (
      pathname === '/.well-known/oauth-protected-resource'
      || pathname === '/.well-known/oauth-protected-resource/api/mcp'
      || pathname === '/.well-known/oauth-authorization-server'
      || pathname === '/api/mcp'
      || pathname.startsWith('/api/mcp/oauth/')
    ) {
      return mcpHandler(request);
    }

    if (pathname === '/api/ai/generate') {
      return handleAiGenerate(request, {
        appId: cfg.appId,
        projectId: cfg.projectId,
        hubProjectId: cfg.projectId,
        ownerUid: cfg.ownerUid,
        ownerEmail: opts.ownerEmail,
        geminiApiKey: cfg.geminiApiKey,
        busFirestore,
        firestore,
        certsUrl: opts.certsUrl,
        certsStore: opts.certsStore,
        fetchImpl,
        now,
      });
    }

    if (pathname.startsWith('/api/bridges/')) {
      const auth = await requireVerifiedOwner(request);
      if (!auth.ok) {
        return errorResponse(401, 'Unauthorized.', 'unauthorized');
      }

      if (pathname === '/api/bridges/alerts' && request.method === 'GET') {
        const maxAlerts = Number(searchParams.get('maxAlerts')) || 10;
        const forceRefresh = searchParams.get('refresh') === '1';
        const data = await bridge.getOverviewEcosystemAlerts({
          maxAlerts,
          targetApp: cfg.appId,
          forceRefresh,
          signal: request.signal,
        });
        return jsonResponse(data);
      }

      if (pathname === '/api/bridges/snapshot' && request.method === 'POST') {
        let body;
        try {
          body = await request.json();
        } catch {
          return errorResponse(400, 'Invalid JSON body.', 'invalid_json');
        }
        try {
          const saved = await bridge.publishSnapshot(body, { signal: request.signal });
          return jsonResponse({ ok: true, snapshot: saved });
        } catch (err) {
          const status = err?.code === 'PII_OR_SECRET_DETECTED' ? 400 : 502;
          return errorResponse(status, err instanceof Error ? err.message : 'Snapshot publish failed.', 'bridge_error');
        }
      }

      if (pathname.startsWith('/api/bridges/snapshot/') && request.method === 'GET') {
        const targetApp = decodeURIComponent(pathname.slice('/api/bridges/snapshot/'.length)).trim().toLowerCase();
        if (!/^[a-z][a-z0-9-]{1,31}$/.test(targetApp)) {
          return errorResponse(400, 'Invalid targetApp.', 'invalid_target_app');
        }
        const snap = await bridge.readSnapshot(targetApp, { signal: request.signal });
        return jsonResponse({ available: Boolean(snap), targetApp, snapshot: snap });
      }

      return errorResponse(404, 'Bridge endpoint not found.', 'not_found');
    }

    return errorResponse(404, 'Not found.', 'not_found');
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const cfg = resolveRuntimeConfig(process.env);
  const handler = createAppProxyHandler();
  startMcpHttpServer(handler, {
    onListen: () => {
      console.error(`[${cfg.appId}-proxy] listening on port ${process.env.PORT || 8080}`);
    },
  });
}
