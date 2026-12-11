import { describe, expect, it, vi } from 'vitest';
import { createEmptyWorkspaceState } from '../../src/domain/types';
import { createAppStore } from '../../src/store/useAppStore';

describe('store/useAppStore', () => {
  it('handles unconfigured, unverified, authenticated, and CRUD transitions', async () => {
    const unconf = createAppStore({ isConfigured: () => false });
    expect(unconf.getSnapshot().authStatus).toBe('unconfigured');
    const unsub = unconf.initAuth();
    unsub();

    const saveSpy = vi.fn(async (_db, _uid, state) => ({
      revisionId: `rev-${state.revision}`,
      monthFingerprints: new Map([['2026-12', 'fp1']]),
    }));

    const store = createAppStore({
      appId: 'demo',
      appName: 'Demo App',
      nowIso: () => '2026-12-11T12:00:00.000Z',
      isConfigured: () => true,
      getServices: () => ({ db: {} as never, auth: {} as never } as never),
      loadWs: async () => ({
        state: createEmptyWorkspaceState(),
        revisionId: null,
        monthFingerprints: new Map(),
      }),
      saveWs: saveSpy,
      fetchAlerts: async () => ({
        available: true,
        cached: false,
        fetchedAt: '2026-12-11T12:00:00.000Z',
        count: 0,
        alerts: [],
      }),
      askAiProxy: async () => ({ ok: true, status: 200, text: 'Réponse IA' }),
      signIn: async () => ({ uid: 'u1', displayName: 'Owner', emailVerified: true } as never),
      signOut: async () => {},
    });

    store.handleAuthUser({ uid: 'u1', displayName: 'Owner', emailVerified: false } as never);
    expect(store.getSnapshot().authStatus).toBe('unverified');

    await store.signIn();
    expect(store.getSnapshot().authStatus).toBe('authenticated');

    const added = await store.addItem({ title: 'Élément A', amount: 12 });
    expect(added).toBe(true);
    expect(store.getSnapshot().workspace.items).toHaveLength(1);
    expect(saveSpy).toHaveBeenCalledTimes(1);

    const itemId = store.getSnapshot().workspace.items[0]!.id;
    const patched = await store.patchItem(itemId, { status: 'archived' });
    expect(patched).toBe(true);
    expect(store.getSnapshot().workspace.items[0]?.status).toBe('archived');

    const badAdd = await store.addItem({ title: '   ' });
    expect(badAdd).toBe(false);
    expect(store.getSnapshot().syncError).toContain('validation_error');
    store.clearError();
    expect(store.getSnapshot().syncError).toBeNull();

    const aiRes = await store.askAi('Bonjour');
    expect(aiRes.ok).toBe(true);
    expect(store.getSnapshot().aiLastResponse).toBe('Réponse IA');

    const removed = await store.removeItem(itemId);
    expect(removed).toBe(true);
    expect(store.getSnapshot().workspace.items).toHaveLength(0);

    await store.signOut();
    expect(store.getSnapshot().authStatus).toBe('signed_out');

    // Error paths on refresh, save, patch, delete, signIn, and askAi
    const errStore = createAppStore({
      isConfigured: () => true,
      getServices: () => ({
        db: {} as never,
        auth: { onAuthStateChanged: vi.fn(() => () => {}) } as never,
      } as never),
      loadWs: async () => {
        throw new Error('load failed');
      },
      saveWs: async () => {
        throw new Error('save failed');
      },
      signIn: async () => {
        throw new Error('popup closed');
      },
      askAiProxy: async () => {
        throw new Error('network down');
      },
    });

    await errStore.signIn();
    expect(errStore.getSnapshot().syncError).toBe('popup closed');

    errStore.handleAuthUser({ uid: 'u2', displayName: null, emailVerified: true } as never);
    await new Promise((r) => setTimeout(r, 0));
    expect(errStore.getSnapshot().syncStatus).toBe('error');

    expect(await errStore.addItem({ title: 'Fail save' })).toBe(false);
    expect(errStore.getSnapshot().syncError).toBe('save failed');
    expect(await errStore.patchItem('missing', { title: 'X' })).toBe(false);
    expect(await errStore.removeItem('missing')).toBe(false);

    const aiErr = await errStore.askAi('test');
    expect(aiErr.ok).toBe(false);
    expect(errStore.getSnapshot().syncError).toBe('network down');

    // Test subscribe and initAuth unconfigured/configured paths
    const listener = vi.fn();
    const unsubListener = errStore.subscribe(listener);
    errStore.clearError();
    expect(listener).toHaveBeenCalledTimes(1);
    unsubListener();

    const unsubInit = errStore.initAuth();
    expect(typeof unsubInit).toBe('function');
    unsubInit();
  });
});
