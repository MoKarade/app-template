// app-mcp.mjs — Composite 3-tool MCP surface (<app>_overview, <app>_query, <app>_manage)
// with OCC, 2-step dryRun -> confirmToken, and "[<AppName>] ÉCRIT." confirmation.
import {
  issueConfirmToken,
  sanitizeAgainstPromptInjection,
  verifyAndConsumeConfirmToken,
} from './mcp-core.mjs';

const CHUNK_MAX_CHARS = 800_000;
const CONFIRM_TTL_SECONDS = 180;

let cachedEnginesPromise = null;

/**
 * Loads the pure domain engine bundled by `cloudrun/proxy/build-engines.mjs`.
 */
async function loadBundledEngines() {
  if (!cachedEnginesPromise) {
    cachedEnginesPromise = import(new URL('./dist/engines.mjs', import.meta.url).href);
  }
  return cachedEnginesPromise;
}

/**
 * Splits serialized JSON into <= 800 KB chunks for Firestore `json_v1` storage.
 */
function packJsonV1(data, maxChars = CHUNK_MAX_CHARS) {
  const json = JSON.stringify(data);
  const jsonChunks = [];
  for (let i = 0; i < json.length; i += maxChars) {
    jsonChunks.push(json.slice(i, i + maxChars));
  }
  return {
    _packedFormat: 'json_v1',
    jsonChunks: jsonChunks.length > 0 ? jsonChunks : ['{}'],
  };
}

/**
 * Unpacks a Firestore `statePayload` (`json_v1` chunked or direct object).
 */
function unpackStatePayload(statePayload, engines) {
  if (!statePayload || typeof statePayload !== 'object') {
    return engines.createEmptyWorkspaceState();
  }
  if (statePayload._packedFormat === 'json_v1' && Array.isArray(statePayload.jsonChunks)) {
    const raw = statePayload.jsonChunks.join('');
    const parsed = JSON.parse(raw);
    return engines.parseWorkspaceState(parsed);
  }
  return engines.parseWorkspaceState(statePayload);
}

/**
 * Builds the 3 composite MCP tool definitions for an app.
 */
export function createAppMcpTools({ appId, appName }) {
  const cleanId = String(appId || 'app').trim().toLowerCase();
  const cleanName = String(appName || cleanId).trim();

  return [
    {
      name: `${cleanId}_overview`,
      description: `Vue d'ensemble honnête de ${cleanName} (aucune donnée fictive, fraîcheur dataAsOf, qualité, alertes écosystème).`,
      inputSchema: {
        type: 'object',
        properties: {
          includeAlerts: { type: 'boolean', description: 'Inclure les alertes ecosystem-bus (défaut: true).' },
          maxAgeHours: { type: 'number', description: 'Seuil de fraîcheur en heures (défaut: 24).' },
        },
        additionalProperties: false,
      },
    },
    {
      name: `${cleanId}_query`,
      description: `Recherche et filtrage paginé des éléments dans ${cleanName}.`,
      inputSchema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['all', 'active', 'archived'] },
          category: { type: 'string' },
          search: { type: 'string' },
          limit: { type: 'number' },
          offset: { type: 'number' },
        },
        additionalProperties: false,
      },
    },
    {
      name: `${cleanId}_manage`,
      description: `Création, mise à jour ou suppression dans ${cleanName} avec OCC et confirmation en 2 étapes (dryRun -> confirmToken).`,
      inputSchema: {
        type: 'object',
        required: ['action'],
        properties: {
          action: { type: 'string', enum: ['create', 'update', 'delete'] },
          id: { type: 'string' },
          data: { type: 'object' },
          expectedRevision: { type: 'number' },
          dryRun: { type: 'boolean', description: 'Par défaut true. Passer false avec confirmToken pour écrire.' },
          confirmToken: { type: 'string' },
        },
        additionalProperties: false,
      },
    },
  ];
}

function sanitizeItemForMcp(item) {
  return {
    id: item.id,
    title: sanitizeAgainstPromptInjection(item.title, 200),
    category: sanitizeAgainstPromptInjection(item.category, 80),
    status: item.status,
    amount: item.amount,
    date: item.date,
    notes: sanitizeAgainstPromptInjection(item.notes, 500),
    quality: item.quality,
    updatedAt: item.updatedAt,
  };
}

/**
 * Creates the MCP `tools/call` dispatcher for the app.
 */
export function createAppMcpCallTool({
  appId,
  appName,
  ownerUid,
  firestore,
  bridge,
  engines: providedEngines = null,
  now = Date.now,
}) {
  const cleanId = String(appId || 'app').trim().toLowerCase();
  const cleanName = String(appName || cleanId).trim();

  async function loadWorkspaceDoc(signal) {
    if (!firestore || !ownerUid || ownerUid === '__OWNER_UID__') {
      return { doc: null, configured: false };
    }
    const doc = await firestore.get(`workspaces/${ownerUid}`, { signal });
    return { doc, configured: true };
  }

  return async function callAppTool(toolName, rawArgs = {}, ctx = {}) {
    const engines = providedEngines ?? await loadBundledEngines();
    const nowIso = new Date(now()).toISOString();
    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};

    if (toolName === `${cleanId}_overview`) {
      const { doc, configured } = await loadWorkspaceDoc(ctx.signal);
      const state = doc?.data?.statePayload
        ? unpackStatePayload(doc.data.statePayload, engines)
        : engines.createEmptyWorkspaceState();
      const maxAgeHours = Number.isFinite(Number(args.maxAgeHours)) ? Number(args.maxAgeHours) : 24;
      const overview = engines.computeOverview(state, nowIso, maxAgeHours);

      let ecosystemAlerts = { cached: false, fetchedAt: nowIso, count: 0, alerts: [] };
      if (args.includeAlerts !== false && bridge) {
        try {
          ecosystemAlerts = await bridge.getOverviewEcosystemAlerts({
            maxAlerts: 5,
            targetApp: cleanId,
            signal: ctx.signal,
          });
        } catch {
          // Graceful degradation when ecosystem-bus is temporarily unreachable
        }
      }

      return {
        appId: cleanId,
        appName: cleanName,
        configured,
        revision: state.revision,
        overview,
        ecosystemAlerts,
      };
    }

    if (toolName === `${cleanId}_query`) {
      const { doc } = await loadWorkspaceDoc(ctx.signal);
      const state = doc?.data?.statePayload
        ? unpackStatePayload(doc.data.statePayload, engines)
        : engines.createEmptyWorkspaceState();
      const result = engines.queryItems(state, {
        status: args.status,
        category: typeof args.category === 'string' ? args.category : undefined,
        search: typeof args.search === 'string' ? args.search : undefined,
        limit: typeof args.limit === 'number' ? args.limit : undefined,
        offset: typeof args.offset === 'number' ? args.offset : undefined,
      });

      return {
        appId: cleanId,
        total: result.total,
        items: result.items.map(sanitizeItemForMcp),
        dataAsOf: state.dataAsOf,
        quality: state.quality,
      };
    }

    if (toolName === `${cleanId}_manage`) {
      const action = String(args.action ?? '').trim();
      if (!['create', 'update', 'delete'].includes(action)) {
        return { ok: false, error: 'invalid_action', message: 'action must be create, update, or delete.' };
      }

      const { doc, configured } = await loadWorkspaceDoc(ctx.signal);
      if (!configured) {
        return {
          ok: false,
          error: 'owner_not_configured',
          message: 'OWNER_UID et Firestore doivent être configurés avant toute écriture.',
        };
      }

      const currentState = doc?.data?.statePayload
        ? unpackStatePayload(doc.data.statePayload, engines)
        : engines.createEmptyWorkspaceState();

      const expectedRevision = typeof args.expectedRevision === 'number' ? args.expectedRevision : undefined;
      const mutation = engines.applyDomainMutation(
        currentState,
        action,
        {
          id: typeof args.id === 'string' ? args.id : undefined,
          data: args.data && typeof args.data === 'object' ? args.data : undefined,
        },
        nowIso,
        expectedRevision,
      );

      if (!mutation.ok) {
        return {
          ok: false,
          error: mutation.error,
          currentRevision: currentState.revision,
        };
      }

      const confirmPayload = {
        action,
        id: args.id ?? null,
        data: args.data ?? null,
        expectedRevision: expectedRevision ?? currentState.revision,
      };

      const isDryRun = args.dryRun !== false || !args.confirmToken;
      if (isDryRun) {
        const issued = await issueConfirmToken({
          busFirestore: bridge?.bus,
          firestore,
          action: `${cleanId}_manage`,
          args: confirmPayload,
          appId: cleanId,
          ttlSeconds: CONFIRM_TTL_SECONDS,
          now,
          signal: ctx.signal,
        });
        return {
          ok: true,
          dryRun: true,
          action,
          preview: mutation.preview,
          currentRevision: currentState.revision,
          nextRevision: mutation.state.revision,
          confirmToken: issued.confirmToken,
          expiresAtIso: issued.expiresAtIso,
          message: `[${cleanName}] Simulation (dryRun). Répétez avec dryRun: false et confirmToken pour écrire.`,
        };
      }

      const verified = await verifyAndConsumeConfirmToken({
        busFirestore: bridge?.bus,
        firestore,
        confirmToken: String(args.confirmToken),
        action: `${cleanId}_manage`,
        args: confirmPayload,
        appId: cleanId,
        now,
        signal: ctx.signal,
      });

      if (!verified.ok) {
        return {
          ok: false,
          error: verified.reason,
          message: `[${cleanName}] Jeton de confirmation invalide ou expiré (${verified.reason}).`,
        };
      }

      const nextDocPayload = {
        ownerId: ownerUid,
        schemaVersion: 1,
        revisionId: `rev-${mutation.state.revision}`,
        statePayload: packJsonV1(mutation.state),
        createdAt: doc?.data?.createdAt ?? nowIso,
        updatedAt: nowIso,
      };

      try {
        await firestore.patch(
          `workspaces/${ownerUid}`,
          nextDocPayload,
          doc?.updateTime
            ? { updateTime: doc.updateTime, signal: ctx.signal }
            : { exists: false, signal: ctx.signal },
        );
      } catch (err) {
        if (err?.code === 'OCC_CONFLICT') {
          return {
            ok: false,
            error: 'occ_conflict',
            message: `[${cleanName}] Conflit OCC : le workspace a été modifié concurremment.`,
          };
        }
        throw err;
      }

      if (bridge) {
        const overview = engines.computeOverview(mutation.state, nowIso);
        await bridge.publishSnapshot(
          {
            totalItems: overview.totalItems,
            activeItems: overview.activeItems,
            dataAsOf: overview.dataAsOf,
            quality: overview.quality,
          },
          { signal: ctx.signal },
        ).catch(() => {});
      }

      return {
        ok: true,
        written: true,
        action,
        message: `[${cleanName}] ÉCRIT. Action "${action}" appliquée (révision ${mutation.state.revision}).`,
        item: mutation.item ?? null,
        revision: mutation.state.revision,
        dataAsOf: mutation.state.dataAsOf,
        quality: mutation.state.quality,
      };
    }

    return null;
  };
}
