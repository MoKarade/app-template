import { describe, expect, it } from 'vitest';
import { computeAgeHours, computeOverview, isDataStale, queryItems } from '../../src/domain/overview';
import { createEmptyWorkspaceState, type WorkspaceState } from '../../src/domain/types';

const SAMPLE_STATE: WorkspaceState = {
  schemaVersion: 1,
  revision: 3,
  dataAsOf: '2026-12-10T10:00:00.000Z',
  quality: 'mesure',
  updatedAt: '2026-12-10T10:00:00.000Z',
  items: [
    {
      id: 'item-1',
      title: 'Assurance auto',
      category: 'vehicule',
      status: 'active',
      amount: 120.5,
      date: '2026-12-09',
      notes: 'Renouvellement annuel',
      quality: 'mesure',
      updatedAt: '2026-12-10T09:00:00.000Z',
    },
    {
      id: 'item-2',
      title: 'Entretien freins',
      category: 'vehicule',
      status: 'archived',
      amount: 240,
      date: '2026-12-01',
      notes: 'Garage centre',
      quality: 'estime',
      updatedAt: '2026-12-01T12:00:00.000Z',
    },
    {
      id: 'item-3',
      title: 'Note sans montant',
      category: 'admin',
      status: 'active',
      amount: null,
      date: '2026-12-10',
      notes: '',
      quality: null,
      updatedAt: '2026-12-10T10:00:00.000Z',
    },
  ],
};

describe('domain/overview', () => {
  it('computes ageHours and staleness accurately', () => {
    expect(computeAgeHours(null, '2026-12-11T10:00:00.000Z')).toBeNull();
    expect(computeAgeHours('invalid', '2026-12-11T10:00:00.000Z')).toBeNull();
    expect(computeAgeHours('2026-12-10T10:00:00.000Z', '2026-12-11T10:00:00.000Z')).toBe(24);
    expect(isDataStale(null, '2026-12-11T10:00:00.000Z')).toBe(false);
    expect(isDataStale('bad-date', '2026-12-11T10:00:00.000Z')).toBe(true);
    expect(isDataStale('2026-12-10T10:00:00.000Z', '2026-12-11T10:00:00.000Z', 24)).toBe(false);
    expect(isDataStale('2026-12-10T10:00:00.000Z', '2026-12-11T11:00:00.000Z', 24)).toBe(true);
  });

  it('computes overview aggregates and propagates conservative estime quality', () => {
    const overview = computeOverview(SAMPLE_STATE, '2026-12-11T12:00:00.000Z', 24);
    expect(overview.isEmpty).toBe(false);
    expect(overview.totalItems).toBe(3);
    expect(overview.activeItems).toBe(2);
    expect(overview.archivedItems).toBe(1);
    expect(overview.totalAmount).toBe(360.5);
    expect(overview.categories).toEqual({ vehicule: 2, admin: 1 });
    expect(overview.quality).toBe('estime');
    expect(overview.stale).toBe(true);
    expect(overview.ageHours).toBe(26);
  });

  it('returns mesure quality when all items are measured', () => {
    const measuredOnly: WorkspaceState = {
      ...SAMPLE_STATE,
      items: [SAMPLE_STATE.items[0]!],
    };
    const overview = computeOverview(measuredOnly, '2026-12-10T12:00:00.000Z');
    expect(overview.quality).toBe('mesure');
    expect(overview.stale).toBe(false);
  });

  it('filters, searches, sorts, and paginates items cleanly', () => {
    const allSorted = queryItems(SAMPLE_STATE);
    expect(allSorted.total).toBe(3);
    expect(allSorted.items.map((i) => i.id)).toEqual(['item-3', 'item-1', 'item-2']);

    const filtered = queryItems(SAMPLE_STATE, {
      status: 'active',
      category: 'VEHICULE',
      search: 'renouvellement',
    });
    expect(filtered.total).toBe(1);
    expect(filtered.items[0]?.id).toBe('item-1');

    const paged = queryItems(SAMPLE_STATE, { offset: 1, limit: 1 });
    expect(paged.total).toBe(3);
    expect(paged.items.map((i) => i.id)).toEqual(['item-1']);

    expect(queryItems(createEmptyWorkspaceState())).toEqual({ total: 0, items: [] });
  });
});
