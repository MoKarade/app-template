import {
  doc,
  getDoc,
  onSnapshot,
  serverTimestamp,
  setDoc,
  type Firestore,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  createEmptyWorkspaceState,
  parseWorkspaceState,
  type WorkspaceState,
} from '../domain/types';
import {
  packJsonV1,
  readShardedCollection,
  unpackJsonV1,
  writeShardedCollection,
} from './shardedCollection';

const FORBIDDEN_SECRET_KEYS = new Set([
  'apiKeys',
  'apiKey',
  'secret',
  'secrets',
  'privateKey',
  'tokens',
]);

export interface SyncLoadResult {
  state: WorkspaceState;
  revisionId: string | null;
  monthFingerprints: Map<string, string>;
}

/**
 * Strips any forbidden secret-like top-level keys before persisting to Firestore.
 */
export function stripForbiddenKeys<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!FORBIDDEN_SECRET_KEYS.has(k)) {
      out[k] = v;
    }
  }
  return out;
}

function decodeWorkspacePayload(statePayload: unknown, shardedItems: unknown[]): WorkspaceState {
  if (!statePayload || typeof statePayload !== 'object') {
    return createEmptyWorkspaceState();
  }
  const rawObj = statePayload as Record<string, unknown>;
  let base: Record<string, unknown>;
  if (rawObj._packedFormat === 'json_v1') {
    base = unpackJsonV1<Record<string, unknown>>(rawObj);
  } else {
    base = rawObj;
  }
  const merged = rawObj.itemsSharded === true && shardedItems.length > 0
    ? { ...base, items: [...shardedItems, ...(Array.isArray(base.items) ? base.items : [])] }
    : base;
  return parseWorkspaceState(merged);
}

/**
 * Loads the owner workspace + monthly sharded items from named Firestore DB.
 */
export async function loadWorkspace(db: Firestore, uid: string): Promise<SyncLoadResult> {
  const wsRef = doc(db, 'workspaces', uid);
  const [wsSnap, sharded] = await Promise.all([
    getDoc(wsRef),
    readShardedCollection(db, uid, 'items'),
  ]);

  if (!wsSnap.exists()) {
    return {
      state: createEmptyWorkspaceState(),
      revisionId: null,
      monthFingerprints: sharded.fingerprints,
    };
  }

  const data = wsSnap.data() as {
    revisionId?: string;
    statePayload?: unknown;
  };
  return {
    state: decodeWorkspacePayload(data.statePayload, sharded.items),
    revisionId: typeof data.revisionId === 'string' ? data.revisionId : null,
    monthFingerprints: sharded.fingerprints,
  };
}

/**
 * Persists workspace state using `json_v1` 800 KB chunking + monthly sharding (`itemsMonths/{AAAA-MM}`).
 */
export async function saveWorkspace(
  db: Firestore,
  uid: string,
  state: WorkspaceState,
  prevFingerprints: ReadonlyMap<string, string> = new Map(),
): Promise<{ revisionId: string; monthFingerprints: Map<string, string> }> {
  const revisionId = `rev-${state.revision}`;
  const shardResult = await writeShardedCollection(
    db,
    uid,
    state.items,
    prevFingerprints,
    revisionId,
    'items',
  );

  const coreState: WorkspaceState = {
    ...state,
    items: shardResult.leftovers,
  };

  const sanitized = stripForbiddenKeys(coreState as unknown as Record<string, unknown>);
  const packed = packJsonV1(sanitized);
  const wsRef = doc(db, 'workspaces', uid);
  const existing = await getDoc(wsRef);

  const payload = {
    ownerId: uid,
    schemaVersion: state.schemaVersion,
    revisionId,
    statePayload: {
      ...packed,
      itemsSharded: state.items.length > shardResult.leftovers.length,
    },
    ...(existing.exists() ? {} : { createdAt: serverTimestamp() }),
    updatedAt: serverTimestamp(),
  };

  await setDoc(wsRef, payload, { merge: existing.exists() });
  return {
    revisionId,
    monthFingerprints: shardResult.nextFingerprints,
  };
}

/**
 * Subscribes to live workspace metadata updates.
 */
export function subscribeWorkspace(
  db: Firestore,
  uid: string,
  onState: (state: WorkspaceState) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  const wsRef = doc(db, 'workspaces', uid);
  return onSnapshot(
    wsRef,
    async () => {
      try {
        const loaded = await loadWorkspace(db, uid);
        onState(loaded.state);
      } catch (err) {
        onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    },
    (err) => {
      onError?.(err instanceof Error ? err : new Error(String(err)));
    },
  );
}
