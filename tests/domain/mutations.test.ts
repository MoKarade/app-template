import { describe, expect, it } from 'vitest';
import {
  applyDomainMutation,
  createItem,
  deleteItem,
  updateItem,
} from '../../src/domain/mutations';
import { createEmptyWorkspaceState } from '../../src/domain/types';

describe('domain/mutations', () => {
  const t1 = '2026-12-11T10:00:00.000Z';
  const t2 = '2026-12-11T11:00:00.000Z';

  it('creates, updates, and deletes items immutably with revision bumps', () => {
    const s0 = createEmptyWorkspaceState();
    const c1 = createItem(s0, { title: 'Premier élément', category: 'budget', amount: 42.5 }, t1, 0);
    expect(c1.ok).toBe(true);
    expect(c1.state.revision).toBe(1);
    expect(c1.state.dataAsOf).toBe(t1);
    expect(c1.state.quality).toBe('mesure');
    expect(s0.items).toHaveLength(0);

    const id = c1.item!.id;
    const u1 = updateItem(c1.state, id, { title: 'Élément modifié', status: 'archived', quality: 'estime' }, t2, 1);
    expect(u1.ok).toBe(true);
    expect(u1.state.revision).toBe(2);
    expect(u1.item?.title).toBe('Élément modifié');
    expect(u1.state.quality).toBe('estime');

    const d1 = deleteItem(u1.state, id, t2, 2);
    expect(d1.ok).toBe(true);
    expect(d1.state.revision).toBe(3);
    expect(d1.state.items).toHaveLength(0);
    expect(d1.state.dataAsOf).toBeNull();
    expect(d1.state.quality).toBeNull();
  });

  it('rejects OCC mismatches, duplicate IDs, missing items, and invalid Zod payloads', () => {
    const s0 = createEmptyWorkspaceState();
    const occFail = createItem(s0, { title: 'Test' }, t1, 99);
    expect(occFail.ok).toBe(false);
    expect(occFail.error).toContain('occ_conflict');

    const badInput = createItem(s0, { title: '   ' }, t1);
    expect(badInput.ok).toBe(false);
    expect(badInput.error).toContain('validation_error');

    const c1 = createItem(s0, { id: 'custom-1', title: 'Alpha' }, t1);
    expect(c1.ok).toBe(true);

    const dup = createItem(c1.state, { id: 'custom-1', title: 'Beta' }, t1);
    expect(dup.ok).toBe(false);
    expect(dup.error).toContain('duplicate_id');

    const missingUpd = updateItem(c1.state, 'nope', { title: 'X' }, t1);
    expect(missingUpd.ok).toBe(false);
    expect(missingUpd.error).toContain('not_found');

    const badUpd = updateItem(c1.state, 'custom-1', { title: '' }, t1);
    expect(badUpd.ok).toBe(false);
    expect(badUpd.error).toContain('validation_error');

    const missingDel = deleteItem(c1.state, 'nope', t1);
    expect(missingDel.ok).toBe(false);
    expect(missingDel.error).toContain('not_found');
  });

  it('dispatches create, update, and delete via applyDomainMutation', () => {
    const s0 = createEmptyWorkspaceState();
    const c = applyDomainMutation(s0, 'create', { data: { id: 'm1', title: 'Via dispatcher' } }, t1, 0);
    expect(c.ok).toBe(true);

    const missingId = applyDomainMutation(c.state, 'update', { data: { title: 'No ID' } }, t1);
    expect(missingId.ok).toBe(false);
    expect(missingId.error).toContain('id is required');

    const u = applyDomainMutation(c.state, 'update', { id: 'm1', data: { amount: 15 } }, t2, 1);
    expect(u.ok).toBe(true);
    expect(u.item?.amount).toBe(15);

    const d = applyDomainMutation(u.state, 'delete', { id: 'm1' }, t2, 2);
    expect(d.ok).toBe(true);
    expect(d.state.items).toHaveLength(0);
  });
});
