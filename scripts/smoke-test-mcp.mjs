#!/usr/bin/env node
/**
 * Smoke test for the Cloud Run MCP + OAuth 2.1 proxy.
 * Supports `--self-test` (boots an ephemeral in-process HTTP server) or `--base-url=<url>`.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { buildEngines } from '../cloudrun/proxy/build-engines.mjs';
import { startMcpHttpServer } from '../cloudrun/proxy/mcp-core.mjs';
import { createAppProxyHandler } from '../cloudrun/proxy/server.mjs';

export async function runMcpSmokeTest({
  baseUrl,
  appId = 'app-template',
  mcpToken = '',
  fetchImpl = fetch,
}) {
  const cleanBase = baseUrl.replace(/\/+$/, '');

  const healthRes = await fetchImpl(`${cleanBase}/api/health`);
  assert.equal(healthRes.status, 200, 'GET /api/health must return 200');
  const healthJson = await healthRes.json();
  assert.equal(healthJson.ok, true);

  const prRes = await fetchImpl(`${cleanBase}/.well-known/oauth-protected-resource`);
  assert.equal(prRes.status, 200, 'Protected resource metadata must return 200');
  const prJson = await prRes.json();
  assert.ok(String(prJson.resource).endsWith('/api/mcp'));

  const asRes = await fetchImpl(`${cleanBase}/.well-known/oauth-authorization-server`);
  assert.equal(asRes.status, 200, 'Authorization server metadata must return 200');
  const asJson = await asRes.json();
  assert.deepEqual(asJson.code_challenge_methods_supported, ['S256']);

  const unauthRes = await fetchImpl(`${cleanBase}/api/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  });
  assert.equal(unauthRes.status, 401, 'Unauthenticated /api/mcp must return 401');
  assert.ok(unauthRes.headers.get('www-authenticate'));

  if (mcpToken) {
    const initRes = await fetchImpl(`${cleanBase}/api/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${mcpToken}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-11-25' },
      }),
    });
    assert.equal(initRes.status, 200);
    const sessionId = initRes.headers.get('mcp-session-id');
    assert.ok(sessionId, 'Mcp-Session-Id header must be present');

    const listRes = await fetchImpl(`${cleanBase}/api/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${mcpToken}`,
        'mcp-session-id': sessionId,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    const names = listJson.result.tools.map((t) => t.name);
    assert.deepEqual(names, [`${appId}_overview`, `${appId}_query`, `${appId}_manage`]);

    const callRes = await fetchImpl(`${cleanBase}/api/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${mcpToken}`,
        'mcp-session-id': sessionId,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: `${appId}_overview`, arguments: { includeAlerts: false } },
      }),
    });
    assert.equal(callRes.status, 200);
    const callJson = await callRes.json();
    assert.equal(callJson.result.isError, false);
  }

  return { ok: true, appId, checkedAuthenticated: Boolean(mcpToken) };
}

export async function runSelfTest() {
  await buildEngines();
  const ephemeralToken = randomBytes(24).toString('base64url');
  const handler = createAppProxyHandler({
    appId: 'smoketest',
    appName: 'Smoke Test',
    tokenPrefix: 'st',
    ownerUid: '__OWNER_UID__',
    mcpToken: ephemeralToken,
  });

  const server = startMcpHttpServer(handler, { port: 0, host: '127.0.0.1' });
  await new Promise((resolve) => server.once('listening', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    return await runMcpSmokeTest({
      baseUrl,
      appId: 'smoketest',
      mcpToken: ephemeralToken,
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) {
    const res = await runSelfTest();
    console.log(`[smoke-test-mcp] PASS self-test (${res.appId})`);
  } else {
    const getArg = (prefix) => args.find((a) => a.startsWith(prefix))?.slice(prefix.length);
    const baseUrl = getArg('--base-url=') || 'http://127.0.0.1:8080';
    const appId = getArg('--app-id=') || process.env.APP_ID || 'app-template';
    const mcpToken = getArg('--mcp-token=') || process.env.MCP_TOKEN || '';
    const res = await runMcpSmokeTest({ baseUrl, appId, mcpToken });
    console.log(`[smoke-test-mcp] PASS ${baseUrl} (authenticated=${res.checkedAuthenticated})`);
  }
}
