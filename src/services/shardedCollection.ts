import {
  collection,
  doc,
  getDocs,
  serverTimestamp,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';

const JSON_V1_MAX_CHUNK_BYTES = 800_000;
const MAX_JSON_CHUNKS = 20;
const MONTH_KEY_RE = /^[0-9]{4}-(0[1-9]|1[0-2])$/;
const MAX_BATCH_OPS = 450;

export interface PackedJsonV1 {
  _packedFormat: 'json_v1';
  jsonChunks: string[];
}

export interface MonthShard<T> {
  month: string;
  items: T[];
  json: string;
  count: number;
  fingerprint: string;
}

export interface MonthPartitionResult<T> {
  months: MonthShard<T>[];
  leftovers: T[];
}

export interface MonthShardWritePlan<T> {
  upserts: MonthShard<T>[];
  deletes: string[];
  nextFingerprints: Map<string, string>;
}

function measureUtf8Bytes(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/**
 * Packs any JSON-serializable payload into `json_v1` chunks bounded by 800 KB UTF-8 each.
 */
export function packJsonV1(data: unknown, maxChunkBytes = JSON_V1_MAX_CHUNK_BYTES): PackedJsonV1 {
  if (!Number.isFinite(maxChunkBytes) || maxChunkBytes <= 0) {
    throw new Error('maxChunkBytes must be positive');
  }
  const json = JSON.stringify(data);
  if (json === undefined) {
    throw new Error('Payload is not JSON-serializable');
  }
  if (json.length === 0) {
    return { _packedFormat: 'json_v1', jsonChunks: ['""'] };
  }

  const chunks: string[] = [];
  let cursor = 0;
  while (cursor < json.length) {
    let end = Math.min(json.length, cursor + maxChunkBytes);
    // Avoid splitting surrogate pairs across chunks
    if (end < json.length) {
      const code = json.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff) {
        end -= 1;
      }
    }
    let slice = json.slice(cursor, end);
    while (measureUtf8Bytes(slice) > maxChunkBytes && end > cursor + 1) {
      end = Math.max(cursor + 1, cursor + Math.floor((end - cursor) * 0.85));
      const code = json.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff && end > cursor + 1) {
        end -= 1;
      }
      slice = json.slice(cursor, end);
    }
    chunks.push(slice);
    cursor = end;
    if (chunks.length > MAX_JSON_CHUNKS) {
      throw new Error(`Payload exceeds ${MAX_JSON_CHUNKS} json_v1 chunks`);
    }
  }

  return {
    _packedFormat: 'json_v1',
    jsonChunks: chunks,
  };
}

/**
 * Unpacks a `json_v1` chunked payload back to its typed representation.
 */
export function unpackJsonV1<T>(packed: unknown): T {
  if (!packed || typeof packed !== 'object') {
    throw new Error('Invalid json_v1 payload');
  }
  const candidate = packed as Partial<PackedJsonV1>;
  if (candidate._packedFormat !== 'json_v1' || !Array.isArray(candidate.jsonChunks) || candidate.jsonChunks.length === 0) {
    throw new Error('Payload is not json_v1');
  }
  const joined = candidate.jsonChunks.join('');
  return JSON.parse(joined) as T;
}

/**
 * Extracts `AAAA-MM` from an ISO date string, or `null` when invalid.
 */
export function monthKeyFromIso(dateStr: unknown): string | null {
  if (typeof dateStr !== 'string' || dateStr.length < 7) return null;
  const key = dateStr.slice(0, 7);
  return MONTH_KEY_RE.test(key) ? key : null;
}

/**
 * Deterministic 53-bit fingerprint for change detection on month shards.
 */
export function fingerprintJson(json: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < json.length; i++) {
    const ch = json.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const hash = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return `${hash.toString(36)}_${json.length.toString(36)}`;
}

/**
 * Partitions records by `AAAA-MM` into `{collection}Months/{AAAA-MM}` shards.
 */
export function partitionByMonth<T extends { date?: unknown }>(items: readonly T[]): MonthPartitionResult<T> {
  const groups = new Map<string, T[]>();
  const leftovers: T[] = [];

  for (const item of items) {
    const key = monthKeyFromIso(item?.date);
    if (!key) {
      leftovers.push(item);
      continue;
    }
    const list = groups.get(key);
    if (list) list.push(item);
    else groups.set(key, [item]);
  }

  const sortedKeys = Array.from(groups.keys()).sort((a, b) => b.localeCompare(a));
  const months: MonthShard<T>[] = [];
  for (const month of sortedKeys) {
    const monthItems = groups.get(month) ?? [];
    const json = JSON.stringify(monthItems);
    if (monthItems.length > 5000 || measureUtf8Bytes(json) > JSON_V1_MAX_CHUNK_BYTES * MAX_JSON_CHUNKS) {
      leftovers.push(...monthItems);
      continue;
    }
    months.push({
      month,
      items: monthItems,
      json,
      count: monthItems.length,
      fingerprint: fingerprintJson(json),
    });
  }

  return { months, leftovers };
}

/**
 * Plans minimal Firestore upserts and deletes by comparing local vs remote month fingerprints.
 */
export function buildMonthShardPlan<T>(
  shards: readonly MonthShard<T>[],
  remoteFingerprints: ReadonlyMap<string, string>,
): MonthShardWritePlan<T> {
  const upserts: MonthShard<T>[] = [];
  const nextFingerprints = new Map<string, string>();
  const activeMonths = new Set<string>();

  for (const shard of shards) {
    activeMonths.add(shard.month);
    nextFingerprints.set(shard.month, shard.fingerprint);
    if (remoteFingerprints.get(shard.month) !== shard.fingerprint) {
      upserts.push(shard);
    }
  }

  const deletes: string[] = [];
  for (const remoteMonth of remoteFingerprints.keys()) {
    if (!activeMonths.has(remoteMonth)) {
      deletes.push(remoteMonth);
    }
  }

  return { upserts, deletes, nextFingerprints };
}

export function shardCollectionName(baseCollection: string): string {
  const clean = baseCollection.trim();
  if (!/^[a-zA-Z0-9_-]+$/.test(clean)) {
    throw new Error(`Invalid collection name: ${baseCollection}`);
  }
  return `${clean}Months`;
}

/**
 * Reads all monthly shard documents from `workspaces/{uid}/{collection}Months`.
 */
export async function readShardedCollection<T>(
  db: Firestore,
  uid: string,
  baseCollection = 'items',
): Promise<{ items: T[]; fingerprints: Map<string, string> }> {
  const subCol = shardCollectionName(baseCollection);
  const snap = await getDocs(collection(db, 'workspaces', uid, subCol));
  const items: T[] = [];
  const fingerprints = new Map<string, string>();

  for (const docSnap of snap.docs) {
    const data = docSnap.data() as {
      month?: unknown;
      jsonChunks?: unknown;
    };
    const month = typeof data.month === 'string' ? data.month : docSnap.id;
    if (!MONTH_KEY_RE.test(month) || !Array.isArray(data.jsonChunks)) continue;
    const rawJson = data.jsonChunks.join('');
    const parsed = JSON.parse(rawJson) as T[];
    if (Array.isArray(parsed)) {
      items.push(...parsed);
      fingerprints.set(month, fingerprintJson(rawJson));
    }
  }

  return { items, fingerprints };
}

/**
 * Commits changed `{collection}Months/{AAAA-MM}` shards in bounded Firestore batches.
 */
export async function writeShardedCollection<T extends { date?: unknown }>(
  db: Firestore,
  uid: string,
  items: readonly T[],
  remoteFingerprints: ReadonlyMap<string, string>,
  revisionId: string,
  baseCollection = 'items',
): Promise<{
  leftovers: T[];
  nextFingerprints: Map<string, string>;
  writtenMonths: number;
  deletedMonths: number;
}> {
  const subCol = shardCollectionName(baseCollection);
  const { months, leftovers } = partitionByMonth(items);
  const plan = buildMonthShardPlan(months, remoteFingerprints);

  const ops: Array<() => void> = [];
  let batch = writeBatch(db);
  let opCount = 0;

  const flushIfFull = async () => {
    if (opCount >= MAX_BATCH_OPS) {
      await batch.commit();
      batch = writeBatch(db);
      opCount = 0;
    }
  };

  for (const shard of plan.upserts) {
    const packed = packJsonV1(shard.items);
    const ref = doc(db, 'workspaces', uid, subCol, shard.month);
    ops.push(() =>
      batch.set(ref, {
        ownerId: uid,
        month: shard.month,
        count: shard.count,
        jsonChunks: packed.jsonChunks,
        revisionId,
        updatedAt: serverTimestamp(),
      }),
    );
  }

  for (const delMonth of plan.deletes) {
    const ref = doc(db, 'workspaces', uid, subCol, delMonth);
    ops.push(() => batch.delete(ref));
  }

  for (const runOp of ops) {
    runOp();
    opCount += 1;
    await flushIfFull();
  }

  if (opCount > 0) {
    await batch.commit();
  }

  return {
    leftovers,
    nextFingerprints: plan.nextFingerprints,
    writtenMonths: plan.upserts.length,
    deletedMonths: plan.deletes.length,
  };
}
