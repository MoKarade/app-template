import { useState, type FormEvent } from 'react';
import { computeOverview, queryItems } from '../domain/overview';
import type { CreateItemInput, DomainItem } from '../domain/types';
import type { AppStoreState } from '../store/useAppStore';
import { FreshnessBanner } from './FreshnessBanner';

export interface AppLayoutProps {
  state: AppStoreState;
  onRefresh: () => void;
  onSignOut: () => void;
  onAddItem: (input: CreateItemInput) => Promise<boolean>;
  onToggleArchive: (item: DomainItem) => Promise<boolean>;
  onRemoveItem: (id: string) => Promise<boolean>;
  onClearError: () => void;
}

export function AppLayout({
  state,
  onRefresh,
  onSignOut,
  onAddItem,
  onToggleArchive,
  onRemoveItem,
  onClearError,
}: AppLayoutProps) {
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('general');
  const [amountRaw, setAmountRaw] = useState('');
  const [search, setSearch] = useState('');

  const overview = computeOverview(state.workspace);
  const { items } = queryItems(state.workspace, { search, limit: 50 });

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) return;
    const parsedAmount = amountRaw.trim() === '' ? null : Number(amountRaw);
    const ok = await onAddItem({
      title: trimmed,
      category: category.trim() || 'general',
      amount: parsedAmount !== null && Number.isFinite(parsedAmount) ? parsedAmount : null,
      quality: 'mesure',
    });
    if (ok) {
      setTitle('');
      setAmountRaw('');
    }
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800 bg-slate-900/80 backdrop-blur">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-widest text-emerald-400">
              {state.appId}
            </p>
            <h1 className="text-lg font-semibold text-white">{state.appName}</h1>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-400">
              {state.syncStatus === 'syncing' ? 'Synchronisation...' : `Rév. ${state.workspace.revision}`}
            </span>
            <button
              type="button"
              onClick={onRefresh}
              className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 cursor-pointer"
            >
              Actualiser
            </button>
            <button
              type="button"
              onClick={onSignOut}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              Déconnexion
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-6 px-4 py-6 sm:px-6">
        <FreshnessBanner
          dataAsOf={overview.dataAsOf}
          quality={overview.quality}
          stale={overview.stale}
          ageHours={overview.ageHours}
          isEmpty={overview.isEmpty}
        />

        {state.syncError && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-950/40 px-4 py-3 text-xs text-rose-200"
          >
            <span>{state.syncError}</span>
            <button
              type="button"
              onClick={onClearError}
              className="rounded px-2 py-1 text-rose-100 hover:bg-rose-900/60 cursor-pointer"
            >
              Fermer
            </button>
          </div>
        )}

        <section aria-label="Indicateurs clés" className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <p className="text-xs text-slate-400">Éléments actifs</p>
            <p className="mt-1 text-2xl font-semibold text-white">{overview.activeItems}</p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <p className="text-xs text-slate-400">Total éléments</p>
            <p className="mt-1 text-2xl font-semibold text-white">{overview.totalItems}</p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <p className="text-xs text-slate-400">Montant agrégé</p>
            <p className="mt-1 text-2xl font-semibold text-white">
              {overview.totalAmount !== null ? `${overview.totalAmount.toFixed(2)} $` : '—'}
            </p>
          </div>
        </section>

        <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 sm:p-5">
          <h2 className="text-sm font-semibold text-white">Ajouter un élément</h2>
          <form onSubmit={handleSubmit} className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-4">
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Titre"
              aria-label="Titre"
              required
              className="sm:col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder:text-slate-500"
            />
            <input
              type="text"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              placeholder="Catégorie"
              aria-label="Catégorie"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder:text-slate-500"
            />
            <div className="flex gap-2">
              <input
                type="number"
                step="0.01"
                value={amountRaw}
                onChange={(e) => setAmountRaw(e.target.value)}
                placeholder="Montant"
                aria-label="Montant"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder:text-slate-500"
              />
              <button
                type="submit"
                className="shrink-0 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-emerald-400 cursor-pointer"
              >
                Ajouter
              </button>
            </div>
          </form>
        </section>

        <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-white">Éléments ({items.length})</h2>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filtrer..."
              aria-label="Filtrer les éléments"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder:text-slate-500"
            />
          </div>

          {items.length === 0 ? (
            <p className="mt-4 text-sm text-slate-400">
              Aucun élément à afficher.
            </p>
          ) : (
            <ul className="mt-4 divide-y divide-slate-800">
              {items.map((item) => (
                <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <p className="text-sm font-medium text-white">{item.title}</p>
                    <p className="text-xs text-slate-400">
                      {item.category} · {item.date} · {item.status === 'active' ? 'Actif' : 'Archivé'}
                      {item.amount !== null ? ` · ${item.amount.toFixed(2)} $` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void onToggleArchive(item)}
                      className="rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800 cursor-pointer"
                    >
                      {item.status === 'active' ? 'Archiver' : 'Restaurer'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void onRemoveItem(item.id)}
                      className="rounded-lg border border-rose-500/30 px-2.5 py-1 text-xs text-rose-300 hover:bg-rose-950/60 cursor-pointer"
                    >
                      Supprimer
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {state.alerts.length > 0 && (
          <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 sm:p-5">
            <h2 className="text-sm font-semibold text-white">Alertes écosystème</h2>
            <ul className="mt-3 space-y-2">
              {state.alerts.map((alert) => (
                <li
                  key={alert.id}
                  className="rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs"
                >
                  <span className="font-semibold text-emerald-400">[{alert.sourceApp}]</span>{' '}
                  <span className="text-white">{alert.title}</span>
                  {alert.summary ? <span className="text-slate-400"> — {alert.summary}</span> : null}
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>
    </div>
  );
}
