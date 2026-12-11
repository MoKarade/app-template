import { useEffect } from 'react';
import { AppLayout } from './components/AppLayout';
import { AuthGate } from './components/AuthGate';
import { appStore, useAppStore } from './store/useAppStore';

export function App() {
  const state = useAppStore();

  useEffect(() => appStore.initAuth(), []);

  return (
    <AuthGate
      appName={state.appName}
      authStatus={state.authStatus}
      errorMessage={state.syncError}
      onSignIn={() => void appStore.signIn()}
      onSignOut={() => void appStore.signOut()}
    >
      <AppLayout
        state={state}
        onRefresh={() => void appStore.refreshWorkspace()}
        onSignOut={() => void appStore.signOut()}
        onAddItem={(input) => appStore.addItem(input)}
        onToggleArchive={(item) =>
          appStore.patchItem(item.id, {
            status: item.status === 'active' ? 'archived' : 'active',
          })
        }
        onRemoveItem={(id) => appStore.removeItem(id)}
        onClearError={() => appStore.clearError()}
      />
    </AuthGate>
  );
}
