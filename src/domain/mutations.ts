import {
  CreateItemInputSchema,
  UpdateItemPatchSchema,
  type CreateItemInput,
  type DomainItem,
  type MutationResult,
  type UpdateItemPatch,
  type WorkspaceState,
} from './types';

function checkExpectedRevision(state: WorkspaceState, expectedRevision?: number): string | null {
  if (expectedRevision !== undefined && expectedRevision !== state.revision) {
    return `occ_conflict: expected revision ${expectedRevision}, current ${state.revision}`;
  }
  return null;
}

function deriveNextQuality(items: readonly DomainItem[]): WorkspaceState['quality'] {
  if (items.length === 0) return null;
  if (items.some((it) => it.quality === 'estime')) return 'estime';
  if (items.some((it) => it.quality === 'mesure')) return 'mesure';
  return null;
}

function generateDeterministicItemId(state: WorkspaceState, nowIso: string): string {
  const compactTime = nowIso.replace(/[^0-9]/g, '').slice(0, 14) || '0';
  let seq = state.items.length + 1;
  let candidate = `item_${compactTime}_${seq}`;
  const existing = new Set(state.items.map((it) => it.id));
  while (existing.has(candidate)) {
    seq += 1;
    candidate = `item_${compactTime}_${seq}`;
  }
  return candidate;
}

/**
 * Purely creates a new item in `WorkspaceState` with Zod validation and optional OCC check.
 */
export function createItem(
  state: WorkspaceState,
  rawInput: CreateItemInput,
  nowIso: string = new Date().toISOString(),
  expectedRevision?: number,
): MutationResult {
  const occErr = checkExpectedRevision(state, expectedRevision);
  if (occErr) return { ok: false, state, error: occErr };

  const parsed = CreateItemInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      state,
      error: `validation_error: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
    };
  }

  const input = parsed.data;
  const itemId = input.id ?? generateDeterministicItemId(state, nowIso);
  if (state.items.some((it) => it.id === itemId)) {
    return { ok: false, state, error: `duplicate_id: ${itemId}` };
  }

  const date = input.date ?? nowIso.slice(0, 10);
  const created: DomainItem = {
    id: itemId,
    title: input.title,
    category: input.category,
    status: input.status,
    amount: input.amount,
    date,
    notes: input.notes,
    quality: input.quality,
    updatedAt: nowIso,
  };

  const nextItems = [created, ...state.items];
  const nextState: WorkspaceState = {
    ...state,
    revision: state.revision + 1,
    items: nextItems,
    dataAsOf: nowIso,
    quality: deriveNextQuality(nextItems),
    updatedAt: nowIso,
  };

  return {
    ok: true,
    state: nextState,
    item: created,
    preview: { action: 'create', item: created },
  };
}

/**
 * Purely updates an existing item by `id` with Zod validation and optional OCC check.
 */
export function updateItem(
  state: WorkspaceState,
  id: string,
  rawPatch: UpdateItemPatch,
  nowIso: string = new Date().toISOString(),
  expectedRevision?: number,
): MutationResult {
  const occErr = checkExpectedRevision(state, expectedRevision);
  if (occErr) return { ok: false, state, error: occErr };

  const idx = state.items.findIndex((it) => it.id === id);
  if (idx === -1) {
    return { ok: false, state, error: `not_found: ${id}` };
  }

  const parsed = UpdateItemPatchSchema.safeParse(rawPatch);
  if (!parsed.success) {
    return {
      ok: false,
      state,
      error: `validation_error: ${parsed.error.issues.map((i) => i.message).join('; ')}`,
    };
  }

  const current = state.items[idx]!;
  const patch = parsed.data;
  const updated: DomainItem = {
    ...current,
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.category !== undefined ? { category: patch.category } : {}),
    ...(patch.status !== undefined ? { status: patch.status } : {}),
    ...(patch.amount !== undefined ? { amount: patch.amount } : {}),
    ...(patch.date !== undefined ? { date: patch.date } : {}),
    ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
    ...(patch.quality !== undefined ? { quality: patch.quality } : {}),
    updatedAt: nowIso,
  };

  const nextItems = state.items.map((it, i) => (i === idx ? updated : it));
  const nextState: WorkspaceState = {
    ...state,
    revision: state.revision + 1,
    items: nextItems,
    dataAsOf: nowIso,
    quality: deriveNextQuality(nextItems),
    updatedAt: nowIso,
  };

  return {
    ok: true,
    state: nextState,
    item: updated,
    preview: { action: 'update', id, before: current, after: updated },
  };
}

/**
 * Purely deletes an existing item by `id` with optional OCC check.
 */
export function deleteItem(
  state: WorkspaceState,
  id: string,
  nowIso: string = new Date().toISOString(),
  expectedRevision?: number,
): MutationResult {
  const occErr = checkExpectedRevision(state, expectedRevision);
  if (occErr) return { ok: false, state, error: occErr };

  const target = state.items.find((it) => it.id === id);
  if (!target) {
    return { ok: false, state, error: `not_found: ${id}` };
  }

  const nextItems = state.items.filter((it) => it.id !== id);
  const nextState: WorkspaceState = {
    ...state,
    revision: state.revision + 1,
    items: nextItems,
    dataAsOf: nextItems.length === 0 ? null : nowIso,
    quality: deriveNextQuality(nextItems),
    updatedAt: nowIso,
  };

  return {
    ok: true,
    state: nextState,
    item: target,
    preview: { action: 'delete', deletedItem: target },
  };
}

/**
 * Unified mutation dispatcher shared by the frontend store and the Cloud Run MCP `<app>_manage` tool.
 */
export function applyDomainMutation(
  state: WorkspaceState,
  action: 'create' | 'update' | 'delete',
  payload: { id?: string; data?: Record<string, unknown> },
  nowIso: string = new Date().toISOString(),
  expectedRevision?: number,
): MutationResult {
  if (action === 'create') {
    return createItem(state, (payload.data ?? {}) as CreateItemInput, nowIso, expectedRevision);
  }
  if (!payload.id || typeof payload.id !== 'string') {
    return { ok: false, state, error: 'validation_error: id is required for update/delete' };
  }
  if (action === 'update') {
    return updateItem(state, payload.id, (payload.data ?? {}) as UpdateItemPatch, nowIso, expectedRevision);
  }
  return deleteItem(state, payload.id, nowIso, expectedRevision);
}
