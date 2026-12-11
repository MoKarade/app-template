import { useSyncExternalStore } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  createItem,
  deleteItem,
  updateItem,
} from '../domain/mutations';
import {
  createEmptyWorkspaceState,
  type CreateItemInput,
  type UpdateItemPatch,
  type WorkspaceState,
} from '../domain/types';
import {
  generateAiViaProxy,
  type AiGenerateResult,
} from '../services/aiProxyClient';
import {
  fetchEcosystemAlerts,
  type EcosystemAlertSummary,
} from '../services/ecosystemClient';
import {
  getFirebaseServices,
  isFirebaseConfigured,
  signInWithGoogle,
  signOutUser,
} from '../services/firebaseClient';
import {
  loadWorkspace,
  saveWorkspace,
} from '../services/workspaceSync';

export type AuthStatus = 'loading' | 'unconfigured' | 'signed_out' | 'unverified' | 'authenticated';
type SyncStatus = 'idle' | 'syncing' | 'synced' | 'error';

interface StoreUser {
  uid: string;
  displayName: string | null;
  emailVerified: boolean;
}

export interface AppStoreState {
  appName: string;
  appId: string;
  authStatus: AuthStatus;
  user: StoreUser | null;
  workspace: WorkspaceState;
  syncStatus: SyncStatus;
  syncError: string | null;
  alerts: EcosystemAlertSummary[];
  aiPending: boolean;
  aiLastResponse: string | null;
}

export interface AppStoreDeps {
  appId?: string;
  appName?: string;
  nowIso?: () => string;
  isConfigured?: () => boolean;
  getServices?: typeof getFirebaseServices;
  signIn?: typeof signInWithGoogle;
  signOut?: typeof signOutUser;
  loadWs?: typeof loadWorkspace;
  saveWs?: typeof saveWorkspace;
  fetchAlerts?: typeof fetchEcosystemAlerts;
  askAiProxy?: typeof generateAiViaProxy;
}

function resolveAppIdentity(deps: AppStoreDeps) {
  const env = (typeof import.meta !== 'undefined' && import.meta.env)
    ? (import.meta.env as Record<string, string | undefined>)
    : {};
  const rawId = deps.appId ?? env.VITE_APP_ID ?? '__APP_ID__';
  const rawName = deps.appName ?? env.VITE_APP_NAME ?? '__APP_NAME__';
  return {
    appId: rawId === '__APP_ID__' ? 'app-template' : rawId,
    appName: rawName === '__APP_NAME__' ? 'App Template' : rawName,
  };
}

export function createAppStore(deps: AppStoreDeps = {}) {
  const identity = resolveAppIdentity(deps);
  const nowIso = deps.nowIso ?? (() => new Date().toISOString());
  const isConfigured = deps.isConfigured ?? isFirebaseConfigured;
  const getServices = deps.getServices ?? getFirebaseServices;
  const signInFn = deps.signIn ?? signInWithGoogle;
  const signOutFn = deps.signOut ?? signOutUser;
  const loadWsFn = deps.loadWs ?? loadWorkspace;
  const saveWsFn = deps.saveWs ?? saveWorkspace;
  const fetchAlertsFn = deps.fetchAlerts ?? fetchEcosystemAlerts;
  const askAiFn = deps.askAiProxy ?? generateAiViaProxy;

  let monthFingerprints = new Map<string, string>();
  const listeners = new Set<() => void>();

  let state: AppStoreState = {
    appId: identity.appId,
    appName: identity.appName,
    authStatus: isConfigured() ? 'loading' : 'unconfigured',
    user: null,
    workspace: createEmptyWorkspaceState(),
    syncStatus: 'idle',
    syncError: null,
    alerts: [],
    aiPending: false,
    aiLastResponse: null,
  };

  function emit() {
    for (const listener of listeners) {
      listener();
    }
  }

  function setState(patch: Partial<AppStoreState>) {
    state = { ...state, ...patch };
    emit();
  }

  function getSnapshot(): AppStoreState {
    return state;
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  async function refreshWorkspace(): Promise<void> {
    const services = getServices();
    const uid = state.user?.uid;
    if (!services || !uid || state.authStatus !== 'authenticated') return;

    setState({ syncStatus: 'syncing', syncError: null });
    try {
      const [wsRes, alertsRes] = await Promise.all([
        loadWsFn(services.db, uid),
        fetchAlertsFn({ maxAlerts: 5 }).catch(() => ({
          available: false,
          cached: false,
          fetchedAt: null,
          count: 0,
          alerts: [],
        })),
      ]);
      monthFingerprints = wsRes.monthFingerprints;
      setState({
        workspace: wsRes.state,
        alerts: alertsRes.alerts,
        syncStatus: 'synced',
        syncError: null,
      });
    } catch (err) {
      setState({
        syncStatus: 'error',
        syncError: err instanceof Error ? err.message : 'Erreur de synchronisation.',
      });
    }
  }

  async function persistNextWorkspace(nextWorkspace: WorkspaceState): Promise<boolean> {
    setState({ workspace: nextWorkspace, syncError: null });
    const services = getServices();
    const uid = state.user?.uid;
    if (!services || !uid || state.authStatus !== 'authenticated') {
      return true;
    }

    setState({ syncStatus: 'syncing' });
    try {
      const saved = await saveWsFn(services.db, uid, nextWorkspace, monthFingerprints);
      monthFingerprints = saved.monthFingerprints;
      setState({ syncStatus: 'synced', syncError: null });
      return true;
    } catch (err) {
      setState({
        syncStatus: 'error',
        syncError: err instanceof Error ? err.message : 'Échec de sauvegarde Cloud Firestore.',
      });
      return false;
    }
  }

  function handleAuthUser(fbUser: User | null): Promise<void> {
    if (!fbUser) {
      monthFingerprints = new Map();
      setState({
        authStatus: 'signed_out',
        user: null,
        workspace: createEmptyWorkspaceState(),
        alerts: [],
        syncStatus: 'idle',
        syncError: null,
      });
      return Promise.resolve();
    }

    const storeUser: StoreUser = {
      uid: fbUser.uid,
      displayName: fbUser.displayName ?? null,
      emailVerified: Boolean(fbUser.emailVerified),
    };

    if (!storeUser.emailVerified) {
      setState({
        authStatus: 'unverified',
        user: storeUser,
        workspace: createEmptyWorkspaceState(),
        syncStatus: 'idle',
      });
      return Promise.resolve();
    }

    setState({
      authStatus: 'authenticated',
      user: storeUser,
    });
    return refreshWorkspace();
  }

  function initAuth(): () => void {
    if (!isConfigured()) {
      setState({ authStatus: 'unconfigured' });
      return () => {};
    }
    const services = getServices();
    if (!services) {
      setState({ authStatus: 'unconfigured' });
      return () => {};
    }
    return onAuthStateChanged(services.auth, handleAuthUser);
  }

  async function signIn(): Promise<void> {
    setState({ syncError: null });
    try {
      const user = await signInFn();
      await handleAuthUser(user);
    } catch (err) {
      setState({
        syncError: err instanceof Error ? err.message : 'Connexion Google impossible.',
      });
    }
  }

  async function signOut(): Promise<void> {
    await signOutFn();
    handleAuthUser(null);
  }

  async function addItem(input: CreateItemInput): Promise<boolean> {
    const res = createItem(state.workspace, input, nowIso(), state.workspace.revision);
    if (!res.ok) {
      setState({ syncError: res.error ?? 'Validation impossible.' });
      return false;
    }
    return persistNextWorkspace(res.state);
  }

  async function patchItem(id: string, patch: UpdateItemPatch): Promise<boolean> {
    const res = updateItem(state.workspace, id, patch, nowIso(), state.workspace.revision);
    if (!res.ok) {
      setState({ syncError: res.error ?? 'Mise à jour impossible.' });
      return false;
    }
    return persistNextWorkspace(res.state);
  }

  async function removeItem(id: string): Promise<boolean> {
    const res = deleteItem(state.workspace, id, nowIso(), state.workspace.revision);
    if (!res.ok) {
      setState({ syncError: res.error ?? 'Suppression impossible.' });
      return false;
    }
    return persistNextWorkspace(res.state);
  }

  async function askAi(prompt: string): Promise<AiGenerateResult> {
    setState({ aiPending: true, syncError: null });
    try {
      const res = await askAiFn({ prompt, appId: state.appId });
      setState({
        aiPending: false,
        aiLastResponse: res.ok ? res.text : state.aiLastResponse,
        syncError: res.ok ? null : (res.error ?? 'Erreur IA'),
      });
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erreur IA';
      setState({ aiPending: false, syncError: msg });
      return { ok: false, status: 500, text: null, error: msg };
    }
  }

  function clearError(): void {
    setState({ syncError: null });
  }

  return {
    getSnapshot,
    subscribe,
    initAuth,
    handleAuthUser,
    signIn,
    signOut,
    refreshWorkspace,
    addItem,
    patchItem,
    removeItem,
    askAi,
    clearError,
  };
}

export const appStore = createAppStore();

export function useAppStore(): AppStoreState {
  return useSyncExternalStore(appStore.subscribe, appStore.getSnapshot, appStore.getSnapshot);
}
