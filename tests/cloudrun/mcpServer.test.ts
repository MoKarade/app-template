import { createHash, createSign, generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildEngines } from '../../cloudrun/proxy/build-engines.mjs';
import { createAppProxyHandler } from '../../cloudrun/proxy/server.mjs';
import { bootstrapNewApp, parseBootstrapArgs, provisionGcpResources } from '../../scripts/bootstrap-new-app.mjs';
import { redirectUriAdmises } from '../../cloudrun/proxy/mcp-core.mjs';
import { runSelfTest } from '../../scripts/smoke-test-mcp.mjs';

function makeInMemoryFirestore(projectId = 'ecosystem-hubperso') {
  const stores = new Map<string, Map<string, { data: Record<string, unknown>; updateTime: string }>>();
  let seq = 0;

  function getDbMap(dbId: string) {
    let m = stores.get(dbId);
    if (!m) {
      m = new Map();
      stores.set(dbId, m);
    }
    return m;
  }

  function makeClient(dbId: string) {
    const dbMap = getDbMap(dbId);
    return {
      projectId,
      dbId,
      async get(docPath: string) {
        const entry = dbMap.get(docPath);
        if (!entry) return null;
        return {
          id: docPath.split('/').pop() ?? '',
          path: docPath,
          updateTime: entry.updateTime,
          data: structuredClone(entry.data),
        };
      },
      async list(collectionPath: string) {
        const prefix = `${collectionPath}/`;
        const documents = [];
        for (const [k, v] of dbMap.entries()) {
          if (k.startsWith(prefix) && !k.slice(prefix.length).includes('/')) {
            documents.push({
              id: k.slice(prefix.length),
              path: k,
              updateTime: v.updateTime,
              data: structuredClone(v.data),
            });
          }
        }
        return { documents, nextPageToken: null };
      },
      async patch(docPath: string, data: Record<string, unknown>, opts: { exists?: boolean; updateTime?: string; updateMask?: string[] } = {}) {
        const existing = dbMap.get(docPath);
        if (opts.exists === false && existing) {
          throw Object.assign(new Error('OCC exists=false conflict'), { code: 'OCC_CONFLICT' });
        }
        if (opts.updateTime && (!existing || existing.updateTime !== opts.updateTime)) {
          throw Object.assign(new Error('OCC updateTime mismatch'), { code: 'OCC_CONFLICT' });
        }
        if (!opts.updateTime && opts.exists !== false) {
          throw Object.assign(new Error('OCC required'), { code: 'OCC_REQUIRED' });
        }
        seq += 1;
        const nextUpdateTime = `2026-12-11T12:00:${String(seq).padStart(2, '0')}.000Z`;
        const nextData = existing && Array.isArray(opts.updateMask)
          ? { ...existing.data, ...data }
          : structuredClone(data);
        dbMap.set(docPath, { data: nextData, updateTime: nextUpdateTime });
        return {
          id: docPath.split('/').pop() ?? '',
          path: docPath,
          updateTime: nextUpdateTime,
          data: structuredClone(nextData),
        };
      },
      sibling(peerDbId: string) {
        return makeClient(peerDbId);
      },
    };
  }

  return makeClient;
}

function signFirebaseRs256Jwt(
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'],
  payload: Record<string, unknown>,
  kid = 'kid-1',
) {
  const headerB64 = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })).toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signer = createSign('RSA-SHA256');
  signer.update(`${headerB64}.${payloadB64}`);
  signer.end();
  const sigB64 = signer.sign(privateKey).toString('base64url');
  return `${headerB64}.${payloadB64}.${sigB64}`;
}

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Cloud Run MCP Proxy, OAuth 2.1, OCC, Spend Guard & Bootstrap', () => {
  it('bundles pure domain engines via build-engines.mjs and passes smoke self-test', async () => {
    const out = await buildEngines();
    expect(fs.existsSync(out)).toBe(true);
    const smoke = await runSelfTest();
    expect(smoke.ok).toBe(true);
    expect(smoke.checkedAuthenticated).toBe(true);
  });

  it('executes OAuth 2.1 Gemini flow with DCR, PKCE S256, and single-use jti anti-replay', async () => {
    await buildEngines();
    const makeClient = makeInMemoryFirestore();
    const firestore = makeClient('testapp');
    const busFirestore = makeClient('ecosystem-bus');
    const mcpToken = 'test-mcp-secret-token-value-12345';

    const handler = createAppProxyHandler({
      appId: 'testapp',
      appName: 'Test App',
      tokenPrefix: 'ta',
      defaultHost: 'testapp.hubperso.com',
      ownerUid: 'owner-uid-1',
      mcpToken,
      firestore,
      busFirestore,
    });

    // Discovery
    const pr = await handler(new Request('https://testapp.hubperso.com/.well-known/oauth-protected-resource'));
    expect(pr.status).toBe(200);
    const prJson = await pr.json() as { resource: string };
    expect(prJson.resource).toBe('https://testapp.hubperso.com/api/mcp');

    const asMeta = await handler(new Request('https://testapp.hubperso.com/.well-known/oauth-authorization-server'));
    expect(asMeta.status).toBe(200);

    // DCR rejects claude.ai and allows Google OAuth redirect
    const badDcr = await handler(
      new Request('https://testapp.hubperso.com/api/mcp/oauth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }),
      }),
    );
    expect(badDcr.status).toBe(400);

    const goodRedirect = 'https://oauth-redirect.googleusercontent.com/r/demo';
    const dcr = await handler(
      new Request('https://testapp.hubperso.com/api/mcp/oauth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ redirect_uris: [goodRedirect] }),
      }),
    );
    expect(dcr.status).toBe(201);
    const { client_id, client_secret } = await dcr.json() as { client_id: string; client_secret: string };

    // PKCE S256
    const verifier = 'v'.repeat(48);
    const challenge = createHash('sha256').update(verifier).digest('base64url');

    const consentGet = await handler(
      new Request(
        `https://testapp.hubperso.com/api/mcp/oauth/authorize?response_type=code&client_id=${encodeURIComponent(client_id)}&redirect_uri=${encodeURIComponent(goodRedirect)}&state=s1&code_challenge=${challenge}&code_challenge_method=S256`,
      ),
    );
    expect(consentGet.status).toBe(200);

    const authPost = await handler(
      new Request('https://testapp.hubperso.com/api/mcp/oauth/authorize', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id,
          redirect_uri: goodRedirect,
          state: 's1',
          code_challenge: challenge,
          code_challenge_method: 'S256',
          cle: mcpToken,
        }).toString(),
      }),
    );
    expect(authPost.status).toBe(302);
    const redirUrl = new URL(authPost.headers.get('location')!);
    const code = redirUrl.searchParams.get('code')!;
    expect(code.startsWith('ta1.')).toBe(true);

    // Token exchange succeeds once
    const tok1 = await handler(
      new Request('https://testapp.hubperso.com/api/mcp/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id,
          client_secret,
          redirect_uri: goodRedirect,
          code,
          code_verifier: verifier,
        }).toString(),
      }),
    );
    expect(tok1.status).toBe(200);
    const tokJson = await tok1.json() as { access_token: string };
    expect(tokJson.access_token.startsWith('ta1.')).toBe(true);

    // Replay of same code fails atomically via ecosystem-bus oauthReplay/{jti}
    const tokReplay = await handler(
      new Request('https://testapp.hubperso.com/api/mcp/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id,
          client_secret,
          redirect_uri: goodRedirect,
          code,
          code_verifier: verifier,
        }).toString(),
      }),
    );
    expect(tokReplay.status).toBe(400);
    expect((await tokReplay.json() as { error: string }).error).toBe('invalid_grant');
  });

  it('runs 3 composite MCP tools with dryRun -> confirmToken, OCC, and [AppName] ÉCRIT.', async () => {
    await buildEngines();
    const makeClient = makeInMemoryFirestore();
    const firestore = makeClient('testapp');
    const busFirestore = makeClient('ecosystem-bus');
    const mcpToken = 'mcp-token-xyz-987654';
    const nowMs = Date.parse('2026-12-11T12:00:00.000Z');

    const handler = createAppProxyHandler({
      appId: 'testapp',
      appName: 'Test App',
      tokenPrefix: 'ta',
      ownerUid: 'owner-uid-1',
      mcpToken,
      firestore,
      busFirestore,
      now: () => nowMs,
    });

    async function callRpc(method: string, params: Record<string, unknown> = {}) {
      const rep = await handler(
        new Request('https://testapp.hubperso.com/api/mcp', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${mcpToken}`,
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        }),
      );
      return rep.json() as Promise<{ result: Record<string, unknown> }>;
    }

    const list = await callRpc('tools/list');
    const tools = list.result.tools as Array<{ name: string }>;
    expect(tools.map((t) => t.name)).toEqual(['testapp_overview', 'testapp_query', 'testapp_manage']);

    // 1) Overview starts empty (No Fake Data)
    const ov1 = await callRpc('tools/call', { name: 'testapp_overview', arguments: {} });
    const ov1Text = JSON.parse(((ov1.result.content as Array<{ text: string }>)[0]!).text);
    expect(ov1Text.overview.isEmpty).toBe(true);
    expect(ov1Text.overview.dataAsOf).toBeNull();

    // 2) Manage dryRun -> confirmToken
    const manageArgs = {
      action: 'create',
      data: { id: 'item-1', title: 'Entrée test', category: 'ops', amount: 75 },
      expectedRevision: 0,
    };
    const dry = await callRpc('tools/call', { name: 'testapp_manage', arguments: manageArgs });
    const dryRes = JSON.parse(((dry.result.content as Array<{ text: string }>)[0]!).text);
    expect(dryRes.dryRun).toBe(true);
    expect(typeof dryRes.confirmToken).toBe('string');

    // Confirm write
    const write = await callRpc('tools/call', {
      name: 'testapp_manage',
      arguments: { ...manageArgs, dryRun: false, confirmToken: dryRes.confirmToken },
    });
    const writeRes = JSON.parse(((write.result.content as Array<{ text: string }>)[0]!).text);
    expect(writeRes.ok).toBe(true);
    expect(writeRes.written).toBe(true);
    expect(writeRes.message).toContain('[Test App] ÉCRIT.');
    expect(writeRes.revision).toBe(1);

    // 3) Query reflects persisted item
    const q = await callRpc('tools/call', { name: 'testapp_query', arguments: { search: 'Entrée' } });
    const qRes = JSON.parse(((q.result.content as Array<{ text: string }>)[0]!).text);
    expect(qRes.total).toBe(1);
    expect(qRes.items[0].title).toBe('Entrée test');

    // 4) OCC revision mismatch rejected
    const occFail = await callRpc('tools/call', {
      name: 'testapp_manage',
      arguments: { action: 'delete', id: 'item-1', expectedRevision: 0 },
    });
    const occRes = JSON.parse(((occFail.result.content as Array<{ text: string }>)[0]!).text);
    expect(occRes.ok).toBe(false);
    expect(occRes.error).toContain('occ_conflict');
  });

  it('enforces Firebase RS256 JWT + aiSpendGuard cap on /api/ai/generate and /api/bridges/*', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const nowMs = Date.parse('2026-12-11T12:00:00.000Z');
    const nowSec = Math.floor(nowMs / 1000);

    const idToken = signFirebaseRs256Jwt(privateKey, {
      aud: 'ecosystem-hubperso',
      iss: 'https://securetoken.google.com/ecosystem-hubperso',
      sub: 'owner-uid-1',
      email_verified: true,
      iat: nowSec - 10,
      exp: nowSec + 3600,
    });

    const makeClient = makeInMemoryFirestore();
    const firestore = makeClient('carai');
    const busFirestore = makeClient('ecosystem-bus');

    let geminiCalls = 0;
    const fakeFetch = async (url: string | URL | Request) => {
      if (String(url).includes('generativelanguage.googleapis.com')) {
        geminiCalls += 1;
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Analyse OK' }] } }],
            usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 500 },
          }),
          { status: 200 },
        );
      }
      return new Response('unexpected', { status: 500 });
    };

    const handler = createAppProxyHandler({
      appId: 'carai',
      appName: 'CarAI',
      tokenPrefix: 'ca',
      ownerUid: 'owner-uid-1',
      geminiApiKey: 'server-only-placeholder-key',
      firestore,
      busFirestore,
      certsStore: { 'kid-1': pubPem },
      fetchImpl: fakeFetch as unknown as typeof fetch,
      now: () => nowMs,
    });

    // Authorized AI call succeeds under $1 CAD cap
    const okAi = await handler(
      new Request('https://carai.hubperso.com/api/ai/generate', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: 'Hello' }] }],
        }),
      }),
    );
    expect(okAi.status).toBe(200);
    expect(geminiCalls).toBe(1);

    // Exhaust carai monthly cap ($1 CAD) in ecosystem-bus and verify 429 fail-closed
    const guardDoc = await busFirestore.get('governance/aiSpendGuard');
    await busFirestore.patch(
      'governance/aiSpendGuard',
      {
        ...guardDoc!.data,
        byApp: {
          carai: { spendCad: 0.99, spendUsd: 0.7, inputTokens: 1000, outputTokens: 500, requests: 1 },
        },
      },
      { updateTime: guardDoc!.updateTime },
    );

    const capAi = await handler(
      new Request('https://carai.hubperso.com/api/ai/generate', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: 'Over cap' }] }],
        }),
      }),
    );
    expect(capAi.status).toBe(429);
    expect((await capAi.json() as { error: { type: string } }).error.type).toBe('budget_cap_reached');
    expect(geminiCalls).toBe(1);

    // Bridges endpoints
    const postSnap = await handler(
      new Request('https://carai.hubperso.com/api/bridges/snapshot', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ odometerKm: 51200 }),
      }),
    );
    expect(postSnap.status).toBe(200);

    const getSnap = await handler(
      new Request('https://carai.hubperso.com/api/bridges/snapshot/carai', {
        method: 'GET',
        headers: { authorization: `Bearer ${idToken}` },
      }),
    );
    expect(getSnap.status).toBe(200);
    expect((await getSnap.json() as { snapshot: { odometerKm: number } }).snapshot.odometerKm).toBe(51200);

    const alertsRep = await handler(
      new Request('https://carai.hubperso.com/api/bridges/alerts', {
        method: 'GET',
        headers: { authorization: `Bearer ${idToken}` },
      }),
    );
    expect(alertsRep.status).toBe(200);

    const piiBlocked = await handler(
      new Request('https://carai.hubperso.com/api/bridges/snapshot', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${idToken}` },
        body: JSON.stringify({ leak: ['AIzaSy', 'B'.repeat(33)].join('') }),
      }),
    );
    expect(piiBlocked.status).toBe(400);

    const badJsonSnap = await handler(
      new Request('https://carai.hubperso.com/api/bridges/snapshot', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${idToken}` },
        body: '{invalid',
      }),
    );
    expect(badJsonSnap.status).toBe(400);

    const badTarget = await handler(
      new Request('https://carai.hubperso.com/api/bridges/snapshot/INVALID!', {
        method: 'GET',
        headers: { authorization: `Bearer ${idToken}` },
      }),
    );
    expect(badTarget.status).toBe(400);

    const unknownBridge = await handler(
      new Request('https://carai.hubperso.com/api/bridges/unknown', {
        method: 'GET',
        headers: { authorization: `Bearer ${idToken}` },
      }),
    );
    expect(unknownBridge.status).toBe(404);
  });

  it('scaffolds a complete new app via bootstrap-new-app.mjs in a temporary directory', async () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'app-factory-'));
    tempDirs.push(tmpBase);
    const targetDir = path.join(tmpBase, 'budget-zen');

    const result = bootstrapNewApp([
      '--id=budgetzen',
      '--name=Budget Zen',
      '--domain=budgetzen.hubperso.com',
      '--prefix=bz',
      '--cap-cad=2',
      '--owner-uid=owner-test-uid',
      `--target-dir=${targetDir}`,
    ]);

    expect(result.id).toBe('budgetzen');
    expect(result.hostingSite).toBe('budgetzen-hub');
    expect(result.filesCopied).toBeGreaterThan(20);

    const firebaseJson = JSON.parse(fs.readFileSync(path.join(targetDir, 'firebase.json'), 'utf8'));
    expect(firebaseJson.hosting.site).toBe('budgetzen-hub');
    expect(firebaseJson.firestore[0].database).toBe('budgetzen');
    expect(firebaseJson.firestore[0].rules).toBe('firestore.budgetzen.rules');
    expect(firebaseJson.hosting.rewrites[0].run.serviceId).toBe('budgetzen-proxy');

    const rulesPath = path.join(targetDir, 'firestore.budgetzen.rules');
    expect(fs.existsSync(rulesPath)).toBe(true);
    expect(fs.existsSync(path.join(targetDir, 'firestore.__APP_ID__.rules'))).toBe(false);
    expect(fs.readFileSync(rulesPath, 'utf8')).toContain("return 'owner-test-uid';");

    const pkg = JSON.parse(fs.readFileSync(path.join(targetDir, 'package.json'), 'utf8'));
    expect(pkg.name).toBe('budgetzen');
    expect(pkg.scripts.bootstrap).toBeUndefined();

    // Verify bundled domain engines build cleanly inside the bootstrapped app
    const builtEngine = await buildEngines(
      targetDir,
      path.join(targetDir, 'cloudrun', 'proxy', 'dist', 'engines.mjs'),
      { nodePaths: [path.resolve(import.meta.dirname, '..', '..', 'node_modules')] },
    );
    expect(fs.existsSync(builtEngine)).toBe(true);

    // Verify parseBootstrapArgs validation & provisionGcpResources idempotency
    expect(redirectUriAdmises('https://oauth-redirect.googleusercontent.com/r/x')).toBe(true);
    expect(() => parseBootstrapArgs(['--id=BAD_ID', '--name=Test'])).toThrow();
    expect(() => parseBootstrapArgs(['--id=valid', '--name='])).toThrow();
    expect(() => parseBootstrapArgs(['--id=valid', '--name=Ok', '--domain=bad'])).toThrow();
    expect(() => parseBootstrapArgs(['--id=valid', '--name=Ok', '--prefix=BAD!'])).toThrow();
    expect(() => parseBootstrapArgs(['--id=valid', '--name=Ok', '--cap-cad=0'])).toThrow();

    const calls: string[][] = [];
    const fakeRunner = (cmd: string, args: string[]) => {
      calls.push([cmd, ...args]);
      if (args.includes('describe')) {
        throw new Error('not found');
      }
      return Buffer.from('');
    };
    const parsedCfg = parseBootstrapArgs([
      '--id=provapp',
      '--name=Prov App',
      '--domain=provapp.hubperso.com',
      '--prefix=pa',
      '--cap-cad=2',
      '--provision-gcp',
    ]);
    provisionGcpResources(parsedCfg, fakeRunner as never);
    expect(calls.some((c) => c[0] === 'gcloud' && c.includes('--quiet') && c.includes('create'))).toBe(true);
    expect(calls.some((c) => c[0] === 'firebase' && c.includes('deploy'))).toBe(true);
  });

  it('handles proxy edge cases (unconfigured owner, invalid actions, invalid confirmToken, 404/401 bridges)', async () => {
    const makeClient = makeInMemoryFirestore();
    const firestore = makeClient('testapp');
    const busFirestore = makeClient('ecosystem-bus');
    const mcpToken = 'edge-mcp-token-123456';

    const unconfiguredHandler = createAppProxyHandler({
      appId: 'testapp',
      appName: 'Test App',
      ownerUid: '__OWNER_UID__',
      mcpToken,
      firestore,
      busFirestore,
    });

    const manageUnconf = await unconfiguredHandler(
      new Request('https://testapp.hubperso.com/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${mcpToken}` },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'testapp_manage', arguments: { action: 'create', data: { title: 'X' } } },
        }),
      }),
    );
    const unconfBody = await manageUnconf.json() as { result: { content: Array<{ text: string }> } };
    expect(JSON.parse(unconfBody.result.content[0]!.text).error).toBe('owner_not_configured');

    const badConfirm = await createAppProxyHandler({
      appId: 'testapp',
      appName: 'Test App',
      ownerUid: 'owner-1',
      mcpToken,
      firestore,
      busFirestore,
    })(
      new Request('https://testapp.hubperso.com/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${mcpToken}` },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'testapp_manage',
            arguments: { action: 'create', data: { title: 'Y' }, dryRun: false, confirmToken: 'invalid-tok' },
          },
        }),
      }),
    );
    const badConfirmJson = await badConfirm.json() as { result: { content: Array<{ text: string }> } };
    expect(JSON.parse(badConfirmJson.result.content[0]!.text).ok).toBe(false);

    const notFound = await unconfiguredHandler(new Request('https://testapp.hubperso.com/unknown-route'));
    expect(notFound.status).toBe(404);
    const unauthBridge = await unconfiguredHandler(new Request('https://testapp.hubperso.com/api/bridges/alerts'));
    expect(unauthBridge.status).toBe(401);
  });
});
