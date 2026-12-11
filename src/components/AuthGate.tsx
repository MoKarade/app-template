import type { ReactNode } from 'react';
import type { AuthStatus } from '../store/useAppStore';

export interface AuthGateProps {
  appName: string;
  authStatus: AuthStatus;
  errorMessage?: string | null;
  onSignIn: () => void;
  onSignOut: () => void;
  children: ReactNode;
}

export function AuthGate({
  appName,
  authStatus,
  errorMessage,
  onSignIn,
  onSignOut,
  children,
}: AuthGateProps) {
  if (authStatus === 'authenticated') {
    return <>{children}</>;
  }

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-6">
      <section className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/90 p-8 shadow-xl">
        <p className="text-xs font-semibold uppercase tracking-widest text-emerald-400">
          Écosystème Hubperso
        </p>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-white">
          {appName}
        </h1>

        {authStatus === 'loading' && (
          <p className="mt-4 text-sm text-slate-300" role="status">
            Vérification de la session Firebase en cours...
          </p>
        )}

        {authStatus === 'unconfigured' && (
          <div className="mt-4 rounded-xl border border-amber-500/30 bg-amber-950/40 p-4 text-sm text-amber-200">
            <p className="font-medium">Configuration Firebase requise</p>
            <p className="mt-1 text-amber-200/80">
              Définissez <code className="font-mono">VITE_FIREBASE_API_KEY</code> et{' '}
              <code className="font-mono">VITE_FIREBASE_APP_ID</code> dans votre environnement.
            </p>
          </div>
        )}

        {authStatus === 'signed_out' && (
          <div className="mt-5 space-y-4">
            <p className="text-sm text-slate-300">
              Connectez-vous avec votre compte Google vérifié pour accéder à votre espace de travail privé.
            </p>
            <button
              type="button"
              onClick={onSignIn}
              className="w-full min-h-11 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400 focus:ring-offset-2 focus:ring-offset-slate-900 cursor-pointer"
            >
              Se connecter avec Google
            </button>
          </div>
        )}

        {authStatus === 'unverified' && (
          <div className="mt-5 space-y-4">
            <p className="rounded-xl border border-rose-500/30 bg-rose-950/40 p-3 text-sm text-rose-200">
              Adresse courriel non vérifiée. Veuillez valider votre adresse Google avant de continuer.
            </p>
            <button
              type="button"
              onClick={onSignOut}
              className="w-full min-h-11 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm font-medium text-slate-200 hover:bg-slate-700 cursor-pointer"
            >
              Changer de compte
            </button>
          </div>
        )}

        {errorMessage && (
          <p role="alert" className="mt-4 text-xs text-rose-300">
            {errorMessage}
          </p>
        )}
      </section>
    </main>
  );
}
