// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/App';
import { AppLayout } from '../../src/components/AppLayout';
import { AuthGate } from '../../src/components/AuthGate';
import { FreshnessBanner } from '../../src/components/FreshnessBanner';
import { createEmptyWorkspaceState } from '../../src/domain/types';
import type { AppStoreState } from '../../src/store/useAppStore';

afterEach(() => {
  cleanup();
});

describe('UI Components (AuthGate, FreshnessBanner, AppLayout)', () => {
  it('renders AuthGate states honestly', () => {
    const onSignIn = vi.fn();
    const onSignOut = vi.fn();

    const { rerender } = render(
      <AuthGate appName="Demo" authStatus="loading" onSignIn={onSignIn} onSignOut={onSignOut}>
        <div>Protected</div>
      </AuthGate>,
    );
    expect(screen.getByRole('status').textContent).toContain('Vérification');

    rerender(
      <AuthGate appName="Demo" authStatus="unconfigured" onSignIn={onSignIn} onSignOut={onSignOut}>
        <div>Protected</div>
      </AuthGate>,
    );
    expect(screen.getByText('Configuration Firebase requise')).toBeTruthy();

    rerender(
      <AuthGate appName="Demo" authStatus="signed_out" errorMessage="Erreur test" onSignIn={onSignIn} onSignOut={onSignOut}>
        <div>Protected</div>
      </AuthGate>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Se connecter avec Google' }));
    expect(onSignIn).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert').textContent).toBe('Erreur test');

    rerender(
      <AuthGate appName="Demo" authStatus="unverified" onSignIn={onSignIn} onSignOut={onSignOut}>
        <div>Protected</div>
      </AuthGate>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Changer de compte' }));
    expect(onSignOut).toHaveBeenCalledTimes(1);

    rerender(
      <AuthGate appName="Demo" authStatus="authenticated" onSignIn={onSignIn} onSignOut={onSignOut}>
        <div>Protected Content</div>
      </AuthGate>,
    );
    expect(screen.getByText('Protected Content')).toBeTruthy();
  });

  it('renders FreshnessBanner for empty, fresh, and stale states', () => {
    const { rerender } = render(
      <FreshnessBanner dataAsOf={null} quality={null} stale={false} ageHours={null} isEmpty={true} />,
    );
    expect(screen.getByRole('status').textContent).toContain('état initial vide');

    rerender(
      <FreshnessBanner dataAsOf="2026-12-11T10:00:00.000Z" quality="mesure" stale={false} ageHours={2} isEmpty={false} />,
    );
    expect(screen.getByRole('status').textContent).toContain('Qualité : Mesuré');

    rerender(
      <FreshnessBanner dataAsOf="2026-12-09T10:00:00.000Z" quality="estime" stale={true} ageHours={50} isEmpty={false} />,
    );
    expect(screen.getByRole('status').textContent).toContain('rafraîchissement conseillé');
    expect(screen.getByRole('status').textContent).toContain('Estimé');
  });

  it('renders AppLayout and dispatches form + item actions', async () => {
    const onAddItem = vi.fn(async () => true);
    const onToggleArchive = vi.fn(async () => true);
    const onRemoveItem = vi.fn(async () => true);
    const onRefresh = vi.fn();
    const onSignOut = vi.fn();
    const onClearError = vi.fn();

    const baseState: AppStoreState = {
      appId: 'demo',
      appName: 'Demo',
      authStatus: 'authenticated',
      user: { uid: 'u1', displayName: 'User', emailVerified: true },
      workspace: {
        ...createEmptyWorkspaceState(),
        revision: 1,
        dataAsOf: '2026-12-11T10:00:00.000Z',
        quality: 'mesure',
        items: [
          {
            id: 'i1',
            title: 'Facture',
            category: 'maison',
            status: 'active',
            amount: 55,
            date: '2026-12-11',
            notes: '',
            quality: 'mesure',
            updatedAt: '2026-12-11T10:00:00.000Z',
          },
        ],
      },
      syncStatus: 'synced',
      syncError: 'Sync warning',
      alerts: [
        {
          id: 'a1',
          sourceApp: 'vigilys',
          severity: 'info',
          title: 'Tout est sain',
          summary: 'RAS',
          createdAt: '2026-12-11T10:00:00.000Z',
        },
      ],
      aiPending: false,
      aiLastResponse: null,
    };

    render(
      <AppLayout
        state={baseState}
        onRefresh={onRefresh}
        onSignOut={onSignOut}
        onAddItem={onAddItem}
        onToggleArchive={onToggleArchive}
        onRemoveItem={onRemoveItem}
        onClearError={onClearError}
      />,
    );

    fireEvent.change(screen.getByLabelText('Titre'), { target: { value: 'Nouvel item' } });
    fireEvent.change(screen.getByLabelText('Montant'), { target: { value: '19.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ajouter' }));
    expect(onAddItem).toHaveBeenCalledWith(expect.objectContaining({ title: 'Nouvel item', amount: 19.5 }));

    fireEvent.change(screen.getByLabelText('Filtrer les éléments'), { target: { value: 'introuvable' } });
    expect(screen.getByText('Aucun élément à afficher.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Filtrer les éléments'), { target: { value: '' } });

    fireEvent.click(screen.getByRole('button', { name: 'Archiver' }));
    expect(onToggleArchive).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Supprimer' }));
    expect(onRemoveItem).toHaveBeenCalledWith('i1');

    fireEvent.click(screen.getByRole('button', { name: 'Fermer' }));
    expect(onClearError).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Actualiser' }));
    expect(onRefresh).toHaveBeenCalledTimes(1);

    cleanup();
    render(<App />);
    expect(screen.getByText('Configuration Firebase requise')).toBeTruthy();
  });
});
