import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmptyWorkspaceState, type WorkspaceState } from '../../src/domain/types';
import { generateAiViaProxy } from '../../src/services/aiProxyClient';
import { fetchEcosystemAlerts, fetchPeerSnapshot } from '../../src/services/ecosystemClient';
import {
  getFirebaseIdToken,
  getFirebaseServices,
  isFirebaseConfigured,
  resetFirebaseServicesForTests,
  resolveFirebaseConfig,
  signInWithGoogle,
  signOutUser,
} from '../../src/services/firebaseClient';
import {
  buildMonthShardPlan,
  fingerprintJson,
  monthKeyFromIso,
  packJsonV1,
  partitionByMonth,
  readShardedCollection,
  shardCollectionName,
  unpackJsonV1,
  writeShardedCollection,
} from '../../src/services/shardedCollection';
import {
  loadWorkspace,
  saveWorkspace,
  stripForbiddenKeys,
  subscribeWorkspace,
} from '../../src/services/workspaceSync';

const firebaseMocks = vi.hoisted(() => ({
  initializeApp: vi.fn(() => ({ name: '[DEFAULT]' })),
  getApps: vi.fn(() => []),
  getApp: vi.fn(() => ({ name: '[DEFAULT]' })),
  initializeFirestore: vi.fn(() => ({ type: 'firestore' })),
  getFirestore: vi.fn(() => ({ type: 'firestore' })),
  initializeAppCheck: vi.fn(() => ({ app: 'check' })),
  ReCaptchaEnterpriseProvider: vi.fn(function MockProvider(this: { key: string }, key: string) {
    this.key = key;
  }),
  getAuth: vi.fn(() => ({
    currentUser: { uid: 'u1', getIdToken: vi.fn(async () => 'mock-id-token') },
  })),
  setPersistence: vi.fn(async () => {}),
  signInWithPopup: vi.fn(async () => ({ user: { uid: 'u1', emailVerified: true } })),
  signOut: vi.fn(async () => {}),
  GoogleAuthProvider: vi.fn(function MockGoogleProvider(this: { scopes: string[]; addScope: (s: string) => void }) {
    this.scopes = [];
    this.addScope = (s: string) => this.scopes.push(s);
  }),
}));

vi.mock('firebase/app', () => ({
  initializeApp: firebaseMocks.initializeApp,
  getApps: firebaseMocks.getApps,
  getApp: firebaseMocks.getApp,
}));

vi.mock('firebase/app-check', () => ({
  initializeAppCheck: firebaseMocks.initializeAppCheck,
  ReCaptchaEnterpriseProvider: firebaseMocks.ReCaptchaEnterpriseProvider,
}));

vi.mock('firebase/auth', () => ({
  browserLocalPersistence: { type: 'LOCAL' },
  getAuth: firebaseMocks.getAuth,
  GoogleAuthProvider: firebaseMocks.GoogleAuthProvider,
  setPersistence: firebaseMocks.setPersistence,
  signInWithPopup: firebaseMocks.signInWithPopup,
  signOut: firebaseMocks.signOut,
}));

const firestoreMocks = vi.hoisted(() => ({
  getDocs: vi.fn(),
  getDoc: vi.fn(),
  setDoc: vi.fn(),
  writeBatch: vi.fn(),
  collection: vi.fn((_db: unknown, ...segs: string[]) => ({ path: segs.join('/') })),
  doc: vi.fn((_db: unknown, ...segs: string[]) => ({ path: segs.join('/') })),
  serverTimestamp: vi.fn(() => '__SERVER_TIMESTAMP__'),
  onSnapshot: vi.fn(),
}));

vi.mock('firebase/firestore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return {
    ...actual,
    collection: firestoreMocks.collection,
    doc: firestoreMocks.doc,
    getDocs: firestoreMocks.getDocs,
    getDoc: firestoreMocks.getDoc,
    setDoc: firestoreMocks.setDoc,
    writeBatch: firestoreMocks.writeBatch,
    serverTimestamp: firestoreMocks.serverTimestamp,
    onSnapshot: firestoreMocks.onSnapshot,
    initializeFirestore: firebaseMocks.initializeFirestore,
    getFirestore: firebaseMocks.getFirestore,
  };
});

describe('services/firebaseClient', () => {
  beforeEach(() => {
    resetFirebaseServicesForTests();
  });

  it('resolves named Firestore DB and detects configuration cleanly', async () => {
    const cfg = resolveFirebaseConfig({
      VITE_FIREBASE_PROJECT_ID: 'ecosystem-hubperso',
      VITE_FIRESTORE_DB_ID: 'carai',
      VITE_FIREBASE_API_KEY: 'public-web-key',
      VITE_FIREBASE_APP_ID: '1:123:web:abc',
    });
    expect(cfg.projectId).toBe('ecosystem-hubperso');
    expect(cfg.firestoreDbId).toBe('carai');
    expect(isFirebaseConfigured({
      VITE_FIREBASE_PROJECT_ID: 'ecosystem-hubperso',
      VITE_FIREBASE_API_KEY: 'public-web-key',
      VITE_FIREBASE_APP_ID: '1:123:web:abc',
    })).toBe(true);
    expect(isFirebaseConfigured({})).toBe(false);
    expect(getFirebaseServices()).toBeNull();
    await expect(signInWithGoogle()).rejects.toThrow('not configured');
    await expect(signOutUser()).resolves.toBeUndefined();
    await expect(getFirebaseIdToken()).resolves.toBeNull();

    vi.stubEnv('VITE_FIREBASE_API_KEY', 'public-key');
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'ecosystem-hubperso');
    vi.stubEnv('VITE_FIREBASE_APP_ID', '1:123:web:abc');
    vi.stubEnv('VITE_FIRESTORE_DB_ID', 'testdb');
    vi.stubEnv('VITE_FIREBASE_APP_CHECK_SITE_KEY', 'site-key-123');
    (globalThis as unknown as { window?: unknown }).window = {};

    try {
      const services = getFirebaseServices();
      expect(services).not.toBeNull();
      expect(services?.config.firestoreDbId).toBe('testdb');
      expect(getFirebaseServices()).toBe(services);
      expect(firebaseMocks.initializeAppCheck).toHaveBeenCalledTimes(1);

      const user = await signInWithGoogle();
      expect(user.uid).toBe('u1');
      expect(await getFirebaseIdToken()).toBe('mock-id-token');
      await signOutUser();
      expect(firebaseMocks.signOut).toHaveBeenCalledTimes(1);
    } finally {
      delete (globalThis as unknown as { window?: unknown }).window;
      vi.unstubAllEnvs();
    }
  });
});

describe('services/shardedCollection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('packs and unpacks json_v1 across multiple chunks', () => {
    const payload = { text: 'a'.repeat(250) };
    const packed = packJsonV1(payload, 100);
    expect(packed._packedFormat).toBe('json_v1');
    expect(packed.jsonChunks.length).toBeGreaterThan(2);
    expect(unpackJsonV1<typeof payload>(packed)).toEqual(payload);

    expect(() => packJsonV1(payload, 0)).toThrow();
    expect(() => packJsonV1(undefined, 100)).toThrow();
    expect(() => unpackJsonV1(null)).toThrow();
    expect(() => unpackJsonV1({ _packedFormat: 'other', jsonChunks: [] })).toThrow();
  });

  it('partitions items by AAAA-MM and builds minimal shard write plans', () => {
    expect(monthKeyFromIso('2026-12-11')).toBe('2026-12');
    expect(monthKeyFromIso('invalid')).toBeNull();
    expect(shardCollectionName('items')).toBe('itemsMonths');
    expect(() => shardCollectionName('bad/col')).toThrow();

    const { months, leftovers } = partitionByMonth([
      { id: '1', date: '2026-12-01' },
      { id: '2', date: '2026-11-15' },
      { id: '3', date: 'not-a-date' },
    ]);

    expect(months.map((m) => m.month)).toEqual(['2026-12', '2026-11']);
    expect(leftovers).toHaveLength(1);

    const fp12 = fingerprintJson(months[0]!.json);
    const plan = buildMonthShardPlan(months, new Map([['2026-12', fp12], ['2026-01', 'old']]));
    expect(plan.upserts.map((u) => u.month)).toEqual(['2026-11']);
    expect(plan.deletes).toEqual(['2026-01']);
  });

  it('reads and writes monthly shards via Firestore batch', async () => {
    const items = [{ id: 'a1', date: '2026-12-05' }];
    firestoreMocks.getDocs.mockResolvedValue({
      docs: [
        {
          id: '2026-12',
          data: () => ({ month: '2026-12', jsonChunks: [JSON.stringify(items)] }),
        },
        {
          id: 'invalid-id',
          data: () => ({ month: 'invalid', jsonChunks: [] }),
        },
      ],
    });

    const readRes = await readShardedCollection({} as never, 'uid-1', 'items');
    expect(readRes.items).toEqual(items);
    expect(readRes.fingerprints.has('2026-12')).toBe(true);

    const setSpy = vi.fn();
    const deleteSpy = vi.fn();
    const commitSpy = vi.fn(async () => {});
    firestoreMocks.writeBatch.mockReturnValue({
      set: setSpy,
      delete: deleteSpy,
      commit: commitSpy,
    });

    const writeRes = await writeShardedCollection(
      {} as never,
      'uid-1',
      items,
      new Map([['2026-10', 'stale-fp']]),
      'rev-1',
      'items',
    );
    expect(writeRes.writtenMonths).toBe(1);
    expect(writeRes.deletedMonths).toBe(1);
    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(commitSpy).toHaveBeenCalledTimes(1);
  });
});

describe('services/workspaceSync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('strips forbidden secret keys and loads/saves sharded workspace', async () => {
    const cleaned = stripForbiddenKeys({
      ok: true,
      apiKeys: 'nope',
      secret: 'nope',
      tokens: 'nope',
    });
    expect(cleaned).toEqual({ ok: true });

    const wsState: WorkspaceState = {
      schemaVersion: 1,
      revision: 2,
      items: [
        {
          id: 'i1',
          title: 'Item 1',
          category: 'general',
          status: 'active',
          amount: 10,
          date: '2026-12-02',
          notes: '',
          quality: 'mesure',
          updatedAt: '2026-12-02T10:00:00.000Z',
        },
      ],
      dataAsOf: '2026-12-02T10:00:00.000Z',
      quality: 'mesure',
      updatedAt: '2026-12-02T10:00:00.000Z',
    };

    const packedCore = packJsonV1({ ...wsState, items: [] });
    firestoreMocks.getDoc.mockResolvedValue({
      exists: () => true,
      data: () => ({
        revisionId: 'rev-2',
        statePayload: { ...packedCore, itemsSharded: true },
      }),
    });
    firestoreMocks.getDocs.mockResolvedValue({
      docs: [
        {
          id: '2026-12',
          data: () => ({ month: '2026-12', jsonChunks: [JSON.stringify(wsState.items)] }),
        },
      ],
    });

    const loaded = await loadWorkspace({} as never, 'uid-1');
    expect(loaded.revisionId).toBe('rev-2');
    expect(loaded.state.items).toHaveLength(1);

    firestoreMocks.writeBatch.mockReturnValue({
      set: vi.fn(),
      delete: vi.fn(),
      commit: vi.fn(async () => {}),
    });
    firestoreMocks.setDoc.mockResolvedValue(undefined);

    const saved = await saveWorkspace({} as never, 'uid-1', wsState, new Map());
    expect(saved.revisionId).toBe('rev-2');
    expect(firestoreMocks.setDoc).toHaveBeenCalledTimes(1);

    firestoreMocks.getDoc.mockResolvedValue({ exists: () => false });
    firestoreMocks.getDocs.mockResolvedValue({ docs: [] });
    const emptyLoaded = await loadWorkspace({} as never, 'uid-2');
    expect(emptyLoaded.state).toEqual(createEmptyWorkspaceState());

    const unsubSpy = vi.fn();
    let snapCb: (() => void) | undefined;
    let errCb: ((e: Error) => void) | undefined;
    firestoreMocks.onSnapshot.mockImplementation((_ref, onNext, onErr) => {
      snapCb = onNext;
      errCb = onErr;
      return unsubSpy;
    });
    const received: WorkspaceState[] = [];
    const errors: Error[] = [];
    const unsub = subscribeWorkspace(
      {} as never,
      'uid-2',
      (s) => received.push(s),
      (e) => errors.push(e),
    );
    await snapCb?.();
    errCb?.(new Error('listener failed'));
    expect(received).toHaveLength(1);
    expect(errors).toHaveLength(1);
    unsub();
    expect(unsubSpy).toHaveBeenCalledTimes(1);
  });
});

describe('services/aiProxyClient & ecosystemClient', () => {
  it('routes AI generation through /api/ai/generate and handles 401/429/200', async () => {
    const unauth = await generateAiViaProxy(
      { prompt: 'Bonjour' },
      { getToken: async () => null },
    );
    expect(unauth.ok).toBe(false);
    expect(unauth.status).toBe(401);

    const capHit = await generateAiViaProxy(
      { prompt: 'Bonjour', appId: 'demo' },
      {
        getToken: async () => 'id-tok',
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              error: { type: 'budget_cap_reached', message: 'Cap reached' },
              budget: { month: '2026-12', appId: 'demo', totalCad: 30, capCadGlobal: 30, appSpendCad: 2, appCapCad: 2 },
            }),
            { status: 429 },
          ),
      },
    );
    expect(capHit.ok).toBe(false);
    expect(capHit.status).toBe(429);

    let calledUrl = '';
    const success = await generateAiViaProxy(
      { prompt: 'Résume', systemInstruction: 'Sois bref', temperature: 0.2 },
      {
        getToken: async () => 'id-tok',
        fetchImpl: async (url) => {
          calledUrl = String(url);
          return new Response(
            JSON.stringify({
              ok: true,
              model: 'gemini-2.5-flash',
              response: { candidates: [{ content: { parts: [{ text: 'Résumé concis.' }] } }] },
            }),
            { status: 200 },
          );
        },
      },
    );
    expect(calledUrl).toBe('/api/ai/generate');
    expect(success.ok).toBe(true);
    expect(success.text).toBe('Résumé concis.');

    const err502 = await generateAiViaProxy(
      { prompt: 'Fail' },
      {
        getToken: async () => 'id-tok',
        fetchImpl: async () => new Response('bad gateway', { status: 502 }),
      },
    );
    expect(err502.ok).toBe(false);
    expect(err502.status).toBe(502);
  });

  it('fetches ecosystem alerts and peer snapshots via /api/bridges/*', async () => {
    const noTok = await fetchEcosystemAlerts({ getToken: async () => null });
    expect(noTok.available).toBe(false);

    const alertsRes = await fetchEcosystemAlerts({
      maxAlerts: 3,
      forceRefresh: true,
      getToken: async () => 'id-tok',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            cached: true,
            fetchedAt: '2026-12-11T12:00:00.000Z',
            count: 1,
            alerts: [{ id: 'e1', sourceApp: 'vigilys', severity: 'info', title: 'OK', summary: '', createdAt: '2026-12-11T12:00:00.000Z' }],
          }),
          { status: 200 },
        ),
    });
    expect(alertsRes.available).toBe(true);
    expect(alertsRes.alerts).toHaveLength(1);

    const snapRes = await fetchPeerSnapshot('carai', {
      getToken: async () => 'id-tok',
      fetchImpl: async () =>
        new Response(JSON.stringify({ available: true, snapshot: { odometerKm: 42000 } }), { status: 200 }),
    });
    expect(snapRes.available).toBe(true);
    expect(snapRes.snapshot?.odometerKm).toBe(42000);

    const snapFail = await fetchPeerSnapshot('carai', {
      getToken: async () => 'id-tok',
      fetchImpl: async () => new Response('err', { status: 500 }),
    });
    expect(snapFail.available).toBe(false);
  });
});
