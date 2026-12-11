import type {
  DataQuality,
  DomainItem,
  DomainOverview,
  QueryItemsFilter,
  QueryItemsResult,
  WorkspaceState,
} from './types';

const DEFAULT_STALE_HOURS = 24;

/**
 * Computes elapsed hours between `dataAsOf` and `nowIso`, returning `null` if timestamps are absent or invalid.
 */
export function computeAgeHours(dataAsOf: string | null, nowIso: string): number | null {
  if (!dataAsOf) return null;
  const asOfMs = Date.parse(dataAsOf);
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(asOfMs) || !Number.isFinite(nowMs)) return null;
  return Math.max(0, Number(((nowMs - asOfMs) / 3_600_000).toFixed(2)));
}

/**
 * Determines whether the workspace data is stale relative to `maxAgeHours`.
 */
export function isDataStale(
  dataAsOf: string | null,
  nowIso: string,
  maxAgeHours = DEFAULT_STALE_HOURS,
): boolean {
  if (!dataAsOf) return false;
  const age = computeAgeHours(dataAsOf, nowIso);
  if (age === null) return true;
  return age > maxAgeHours;
}

function aggregateQuality(items: readonly DomainItem[], fallback: DataQuality): DataQuality {
  if (items.length === 0) return fallback;
  let hasMesure = false;
  let hasEstime = false;
  for (const item of items) {
    if (item.quality === 'estime') hasEstime = true;
    else if (item.quality === 'mesure') hasMesure = true;
  }
  if (hasEstime) return 'estime';
  if (hasMesure) return 'mesure';
  return fallback;
}

/**
 * Pure summary calculation for both UI KPIs and `<app>_overview` MCP tool.
 * Strictly honors No Fake Data: empty workspace yields 0 counts and null totals/timestamps.
 */
export function computeOverview(
  state: WorkspaceState,
  nowIso: string = new Date().toISOString(),
  maxAgeHours = DEFAULT_STALE_HOURS,
): DomainOverview {
  const items = state.items;
  let activeItems = 0;
  let archivedItems = 0;
  let numericSum = 0;
  let hasNumericAmount = false;
  const categories: Record<string, number> = {};

  for (const item of items) {
    if (item.status === 'active') activeItems += 1;
    else archivedItems += 1;

    if (typeof item.amount === 'number' && Number.isFinite(item.amount)) {
      numericSum += item.amount;
      hasNumericAmount = true;
    }

    categories[item.category] = (categories[item.category] ?? 0) + 1;
  }

  const ageHours = computeAgeHours(state.dataAsOf, nowIso);
  const stale = isDataStale(state.dataAsOf, nowIso, maxAgeHours);

  return {
    isEmpty: items.length === 0,
    totalItems: items.length,
    activeItems,
    archivedItems,
    totalAmount: hasNumericAmount ? Number(numericSum.toFixed(2)) : null,
    categories,
    dataAsOf: state.dataAsOf,
    quality: items.length === 0 ? state.quality : aggregateQuality(items, state.quality),
    stale,
    ageHours,
  };
}

/**
 * Pure filtering, sorting, and pagination over workspace items.
 */
export function queryItems(state: WorkspaceState, filter: QueryItemsFilter = {}): QueryItemsResult {
  const statusFilter = filter.status ?? 'all';
  const categoryFilter = filter.category?.trim().toLowerCase() ?? '';
  const searchFilter = filter.search?.trim().toLowerCase() ?? '';
  const offset = Math.max(0, Math.floor(filter.offset ?? 0));
  const limit = Math.max(1, Math.min(200, Math.floor(filter.limit ?? 50)));

  const matched = state.items.filter((item) => {
    if (statusFilter !== 'all' && item.status !== statusFilter) return false;
    if (categoryFilter && item.category.toLowerCase() !== categoryFilter) return false;
    if (searchFilter) {
      const hay = `${item.title} ${item.category} ${item.notes}`.toLowerCase();
      if (!hay.includes(searchFilter)) return false;
    }
    return true;
  });

  const sorted = [...matched].sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date);
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  return {
    total: sorted.length,
    items: sorted.slice(offset, offset + limit),
  };
}
