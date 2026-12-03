import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);

function createFirestoreInstance(): Firestore {
  try {
    return initializeFirestore(
      app,
      typeof window !== 'undefined'
        ? {
            experimentalForceLongPolling: true,
            experimentalLongPollingOptions: { timeoutSeconds: 15 },
          }
        : {},
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
}

export const db = createFirestoreInstance();
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function reportFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): Error {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  const serialized = JSON.stringify(errInfo);
  console.error('Firestore Error: ', serialized);
  return new Error(serialized);
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  throw reportFirestoreError(error, operationType, path);
}

let sdkChannelDegradedUntilMs = 0;

export function markSdkChannelDegraded(durationMs = 45_000): void {
  sdkChannelDegradedUntilMs = Math.max(sdkChannelDegradedUntilMs, Date.now() + durationMs);
}

export function markSdkChannelHealthy(): void {
  sdkChannelDegradedUntilMs = 0;
}

export function isSdkChannelDegraded(): boolean {
  return Date.now() < sdkChannelDegradedUntilMs;
}

async function testConnection() {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    markSdkChannelDegraded();
    return;
  }
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    markSdkChannelHealthy();
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      markSdkChannelDegraded();
      try {
        const restRes = await fetch(
          `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents/test/connection?key=${firebaseConfig.apiKey}`
        );
        if (restRes.status === 403 || restRes.status === 200) {
          console.warn('Firestore streaming channel is slow on this network; REST reachability confirmed.');
          return;
        }
      } catch {
        // Network unreachable
      }
      console.error('Please check your Firebase configuration.');
      return;
    }
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code || '').toLowerCase()
        : '';
    if (code === 'permission-denied') {
      markSdkChannelHealthy();
    }
  }
}

void testConnection();
