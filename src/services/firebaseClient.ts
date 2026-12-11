import { getApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  initializeAppCheck,
  ReCaptchaEnterpriseProvider,
  type AppCheck,
} from 'firebase/app-check';
import {
  browserLocalPersistence,
  getAuth,
  GoogleAuthProvider,
  setPersistence,
  signInWithPopup,
  signOut,
  type Auth,
  type User,
} from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  type Firestore,
} from 'firebase/firestore';

export interface FirebaseEnvConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
  firestoreDbId: string;
  appCheckSiteKey: string;
}

export interface FirebaseServices {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  appCheck: AppCheck | null;
  googleProvider: GoogleAuthProvider;
  config: FirebaseEnvConfig;
}

let cachedServices: FirebaseServices | null = null;

/**
 * Resolves public Firebase client configuration from Vite env vars (zero hardcoded secrets).
 */
export function resolveFirebaseConfig(
  env: Record<string, string | undefined> = import.meta.env as Record<string, string | undefined>,
): FirebaseEnvConfig {
  const projectId = (env.VITE_FIREBASE_PROJECT_ID ?? 'ecosystem-hubperso').trim();
  const dbFallback = (env.VITE_APP_ID ?? '__APP_ID__').trim() || '__APP_ID__';
  return {
    apiKey: (env.VITE_FIREBASE_API_KEY ?? '').trim(),
    authDomain: (env.VITE_FIREBASE_AUTH_DOMAIN ?? `${projectId}.firebaseapp.com`).trim(),
    projectId,
    appId: (env.VITE_FIREBASE_APP_ID ?? '').trim(),
    firestoreDbId: (env.VITE_FIRESTORE_DB_ID ?? dbFallback).trim() || dbFallback,
    appCheckSiteKey: (env.VITE_FIREBASE_APP_CHECK_SITE_KEY ?? '').trim(),
  };
}

/**
 * Returns true when minimal Firebase client environment variables are configured.
 */
export function isFirebaseConfigured(
  env: Record<string, string | undefined> = import.meta.env as Record<string, string | undefined>,
): boolean {
  const cfg = resolveFirebaseConfig(env);
  return Boolean(cfg.apiKey && cfg.projectId && cfg.appId);
}

/**
 * Lazily initializes Firebase App, Auth, named Firestore DB (`VITE_FIRESTORE_DB_ID`), and App Check.
 */
export function getFirebaseServices(): FirebaseServices | null {
  if (cachedServices) return cachedServices;
  const config = resolveFirebaseConfig();
  if (!config.apiKey || !config.projectId || !config.appId) {
    return null;
  }

  const app = getApps().length > 0
    ? getApp()
    : initializeApp({
      apiKey: config.apiKey,
      authDomain: config.authDomain,
      projectId: config.projectId,
      appId: config.appId,
    });

  let db: Firestore;
  try {
    db = initializeFirestore(
      app,
      { experimentalAutoDetectLongPolling: true },
      config.firestoreDbId,
    );
  } catch {
    db = getFirestore(app, config.firestoreDbId);
  }

  const auth = getAuth(app);
  if (typeof window !== 'undefined' && typeof setPersistence === 'function' && browserLocalPersistence) {
    void setPersistence(auth, browserLocalPersistence).catch(() => {});
  }

  let appCheck: AppCheck | null = null;
  if (typeof window !== 'undefined' && config.appCheckSiteKey) {
    try {
      appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaEnterpriseProvider(config.appCheckSiteKey),
        isTokenAutoRefreshEnabled: true,
      });
    } catch {
      appCheck = null;
    }
  }

  const googleProvider = new GoogleAuthProvider();
  googleProvider.addScope('https://www.googleapis.com/auth/userinfo.email');

  cachedServices = { app, auth, db, appCheck, googleProvider, config };
  return cachedServices;
}

/**
 * Resets cached Firebase client handle (for tests).
 */
export function resetFirebaseServicesForTests(): void {
  cachedServices = null;
}

export async function signInWithGoogle(): Promise<User> {
  const services = getFirebaseServices();
  if (!services) {
    throw new Error('Firebase client is not configured.');
  }
  const cred = await signInWithPopup(services.auth, services.googleProvider);
  return cred.user;
}

export async function signOutUser(): Promise<void> {
  const services = getFirebaseServices();
  if (!services) return;
  await signOut(services.auth);
}

export async function getFirebaseIdToken(): Promise<string | null> {
  const services = getFirebaseServices();
  const user = services?.auth.currentUser;
  if (!user) return null;
  return user.getIdToken();
}
