import { getFirebaseIdToken } from './firebaseClient';

export interface EcosystemAlertSummary {
  id: string;
  sourceApp: string;
  severity: 'info' | 'warn' | 'critical';
  title: string;
  summary: string;
  createdAt: string;
}

export interface EcosystemAlertsResponse {
  available: boolean;
  cached: boolean;
  fetchedAt: string | null;
  count: number;
  alerts: EcosystemAlertSummary[];
  error?: string;
}

export interface PeerSnapshotResponse {
  available: boolean;
  targetApp: string;
  snapshot: Record<string, unknown> | null;
  error?: string;
}

interface ClientOpts {
  fetchImpl?: typeof fetch;
  getToken?: () => Promise<string | null>;
  basePath?: string;
}

/**
 * Fetches compact ecosystem alerts via `/api/bridges/alerts`.
 */
export async function fetchEcosystemAlerts(
  opts: ClientOpts & { maxAlerts?: number; forceRefresh?: boolean } = {},
): Promise<EcosystemAlertsResponse> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const getToken = opts.getToken ?? getFirebaseIdToken;
  const basePath = opts.basePath ?? '/api/bridges';

  const token = await getToken();
  if (!token) {
    return { available: false, cached: false, fetchedAt: null, count: 0, alerts: [], error: 'unauthenticated' };
  }

  const params = new URLSearchParams();
  if (opts.maxAlerts) params.set('maxAlerts', String(opts.maxAlerts));
  if (opts.forceRefresh) params.set('refresh', '1');
  const qs = params.toString();

  const rep = await fetchFn(`${basePath}/alerts${qs ? `?${qs}` : ''}`, {
    method: 'GET',
    headers: { authorization: `Bearer ${token}` },
  });

  if (!rep.ok) {
    return {
      available: false,
      cached: false,
      fetchedAt: null,
      count: 0,
      alerts: [],
      error: `http_${rep.status}`,
    };
  }

  const data = await rep.json() as {
    cached?: boolean;
    fetchedAt?: string;
    count?: number;
    alerts?: EcosystemAlertSummary[];
  };
  const alerts = Array.isArray(data.alerts) ? data.alerts : [];
  return {
    available: true,
    cached: Boolean(data.cached),
    fetchedAt: data.fetchedAt ?? null,
    count: typeof data.count === 'number' ? data.count : alerts.length,
    alerts,
  };
}

/**
 * Reads a peer app snapshot from `ecosystem-bus` via `/api/bridges/snapshot/:targetApp`.
 */
export async function fetchPeerSnapshot(
  targetApp: string,
  opts: ClientOpts = {},
): Promise<PeerSnapshotResponse> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const getToken = opts.getToken ?? getFirebaseIdToken;
  const basePath = opts.basePath ?? '/api/bridges';

  const token = await getToken();
  if (!token) {
    return { available: false, targetApp, snapshot: null, error: 'unauthenticated' };
  }

  const rep = await fetchFn(`${basePath}/snapshot/${encodeURIComponent(targetApp)}`, {
    method: 'GET',
    headers: { authorization: `Bearer ${token}` },
  });

  if (!rep.ok) {
    return { available: false, targetApp, snapshot: null, error: `http_${rep.status}` };
  }

  const data = await rep.json() as { available?: boolean; snapshot?: Record<string, unknown> | null };
  return {
    available: Boolean(data.available),
    targetApp,
    snapshot: data.snapshot ?? null,
  };
}
