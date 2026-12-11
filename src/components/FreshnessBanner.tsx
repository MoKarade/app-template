import type { DataQuality } from '../domain/types';

export interface FreshnessBannerProps {
  dataAsOf: string | null;
  quality: DataQuality;
  stale: boolean;
  ageHours: number | null;
  isEmpty: boolean;
}

function qualityLabel(quality: DataQuality): string {
  if (quality === 'mesure') return 'Mesuré';
  if (quality === 'estime') return 'Estimé';
  return 'Aucune donnée';
}

export function FreshnessBanner({
  dataAsOf,
  quality,
  stale,
  ageHours,
  isEmpty,
}: FreshnessBannerProps) {
  if (isEmpty || !dataAsOf) {
    return (
      <div
        role="status"
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/70 px-4 py-3 text-xs text-slate-300"
      >
        <span>Aucune donnée enregistrée pour le moment (état initial vide).</span>
        <span className="rounded-full border border-slate-700 px-2.5 py-0.5 font-medium text-slate-400">
          Qualité : {qualityLabel(quality)}
        </span>
      </div>
    );
  }

  const toneClass = stale
    ? 'border-amber-500/40 bg-amber-950/40 text-amber-200'
    : 'border-emerald-500/30 bg-emerald-950/30 text-emerald-200';

  return (
    <div
      role="status"
      className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-3 text-xs ${toneClass}`}
    >
      <span>
        Données à jour au <time dateTime={dataAsOf}>{dataAsOf.slice(0, 16).replace('T', ' ')}</time>
        {ageHours !== null ? ` (${ageHours} h)` : ''}
        {stale ? ' — rafraîchissement conseillé' : ''}
      </span>
      <span className="rounded-full border border-current/30 px-2.5 py-0.5 font-medium">
        Qualité : {qualityLabel(quality)}
      </span>
    </div>
  );
}
