import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Timestamp,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  auth,
  db,
  handleFirestoreError,
  isSdkChannelDegraded,
  markSdkChannelDegraded,
  markSdkChannelHealthy,
  OperationType,
  reportFirestoreError,
} from './firebase';
import type { ChatMessage, QuizData, StudySession } from '../types/study';

const FIRESTORE_DOC_ROOT = `projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents`;
const FIRESTORE_REST_BASE = `https://firestore.googleapis.com/v1/${FIRESTORE_DOC_ROOT}`;

const inFlightSessionCreations = new Map<string, Promise<boolean>>();
const inFlightSessionWriteQueues = new Map<string, Promise<void>>();

async function refreshVerifiedIdToken(): Promise<boolean> {
  const currentUser = auth.currentUser;
  if (!currentUser) return false;
  try {
    await currentUser.getIdToken(true);
    return true;
  } catch {
    return false;
  }
}

function enqueueSessionWrite<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = inFlightSessionWriteQueues.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  const tracked = next.then(
    () => undefined,
    () => undefined
  );
  inFlightSessionWriteQueues.set(key, tracked);
  void tracked.finally(() => {
    if (inFlightSessionWriteQueues.get(key) === tracked) {
      inFlightSessionWriteQueues.delete(key);
    }
  });
  return next;
}

const SDK_OP_TIMEOUT_MS = 11000;

function withSdkTimeout<T>(promise: Promise<T>, timeoutMs = SDK_OP_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Could not reach Cloud Firestore within timeout (client is offline).'));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function isOfflineOrUnavailableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = 'code' in err ? String((err as { code?: unknown }).code || '').toLowerCase() : '';
  const message =
    err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    message.includes('client is offline') ||
    message.includes('could not reach cloud firestore') ||
    message.includes('failed to get document') ||
    message.includes('network error') ||
    message.includes('network request failed')
  );
}

function isPermissionDeniedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = 'code' in err ? String((err as { code?: unknown }).code || '').toLowerCase() : '';
  const message =
    err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    code === 'permission-denied' ||
    message.includes('missing or insufficient permissions') ||
    message.includes('permission_denied')
  );
}

interface FirestoreRestDoc {
  fields?: Record<
    string,
    {
      stringValue?: string;
      integerValue?: string | number;
      doubleValue?: number;
    }
  >;
}

async function ensureUserProfileViaRest(
  uid: string,
  cleanName: string
): Promise<{ totalCompletedPomodoros: number; totalFocusMinutes: number } | null> {
  const currentUser = auth.currentUser;
  if (!currentUser || currentUser.uid !== uid) return null;

  let idToken: string;
  try {
    idToken = await currentUser.getIdToken();
  } catch {
    return null;
  }

  const docUrl = `${FIRESTORE_REST_BASE}/users/${encodeURIComponent(uid)}`;
  let res = await fetch(docUrl, {
    headers: { Authorization: `Bearer ${idToken}` },
  });

  if (res.status === 401 || res.status === 403) {
    try {
      idToken = await currentUser.getIdToken(true);
      res = await fetch(docUrl, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
    } catch {
      // Keep original status
    }
  }

  if (res.ok) {
    const docData = (await res.json()) as FirestoreRestDoc;
    const f = docData.fields;
    return {
      totalCompletedPomodoros: Number(
        f?.totalCompletedPomodoros?.integerValue ?? f?.totalCompletedPomodoros?.doubleValue ?? 0
      ),
      totalFocusMinutes: Number(
        f?.totalFocusMinutes?.integerValue ?? f?.totalFocusMinutes?.doubleValue ?? 0
      ),
    };
  }

  if (res.status === 403) {
    throw new Error('Missing or insufficient permissions.');
  }

  if (res.status === 404) {
    const sendProfileCommit = (token: string) =>
      fetch(`${FIRESTORE_REST_BASE}:commit`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          writes: [
            {
              update: {
                name: `${FIRESTORE_DOC_ROOT}/users/${uid}`,
                fields: {
                  uid: { stringValue: uid },
                  displayName: { stringValue: cleanName },
                  totalCompletedPomodoros: { integerValue: '0' },
                  totalFocusMinutes: { integerValue: '0' },
                },
              },
              currentDocument: { exists: false },
              updateTransforms: [
                { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
                { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
              ],
            },
          ],
        }),
      });

    let commitRes = await sendProfileCommit(idToken);
    if (commitRes.status === 401 || commitRes.status === 403) {
      try {
        idToken = await currentUser.getIdToken(true);
        commitRes = await sendProfileCommit(idToken);
      } catch {
        // Keep original status
      }
    }

    if (commitRes.ok) {
      return { totalCompletedPomodoros: 0, totalFocusMinutes: 0 };
    }
    if (commitRes.status === 403) {
      throw new Error('Missing or insufficient permissions.');
    }
    if (commitRes.status === 409) {
      const retryRes = await fetch(docUrl, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (retryRes.ok) {
        const docData = (await retryRes.json()) as FirestoreRestDoc;
        const f = docData.fields;
        return {
          totalCompletedPomodoros: Number(
            f?.totalCompletedPomodoros?.integerValue ?? f?.totalCompletedPomodoros?.doubleValue ?? 0
          ),
          totalFocusMinutes: Number(
            f?.totalFocusMinutes?.integerValue ?? f?.totalFocusMinutes?.doubleValue ?? 0
          ),
        };
      }
    }
  }

  return null;
}

async function createStudySessionViaRest(
  uid: string,
  cleanId: string,
  title: string,
  topic: string
): Promise<boolean> {
  const currentUser = auth.currentUser;
  if (!currentUser || currentUser.uid !== uid) return false;

  let idToken: string;
  try {
    idToken = await currentUser.getIdToken();
  } catch {
    return false;
  }

  const docUrl = `${FIRESTORE_REST_BASE}/users/${encodeURIComponent(uid)}/sessions/${encodeURIComponent(cleanId)}`;
  let checkRes = await fetch(docUrl, {
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (checkRes.status === 401 || checkRes.status === 403) {
    try {
      idToken = await currentUser.getIdToken(true);
      checkRes = await fetch(docUrl, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
    } catch {
      // Keep original status
    }
  }
  if (checkRes.ok) {
    return true;
  }
  if (checkRes.status === 403) {
    throw new Error('Missing or insufficient permissions.');
  }

  const sendSessionCommit = (token: string) =>
    fetch(`${FIRESTORE_REST_BASE}:commit`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        writes: [
          {
            update: {
              name: `${FIRESTORE_DOC_ROOT}/users/${uid}/sessions/${cleanId}`,
              fields: {
                id: { stringValue: cleanId },
                userId: { stringValue: uid },
                title: { stringValue: title },
                topic: { stringValue: topic },
                completedPomodoros: { integerValue: '0' },
              },
            },
            currentDocument: { exists: false },
            updateTransforms: [
              { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
              { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
            ],
          },
        ],
      }),
    });

  let commitRes = await sendSessionCommit(idToken);
  if (commitRes.status === 401 || commitRes.status === 403) {
    try {
      idToken = await currentUser.getIdToken(true);
      commitRes = await sendSessionCommit(idToken);
    } catch {
      // Keep original status
    }
  }

  if (commitRes.status === 403) {
    throw new Error('Missing or insufficient permissions.');
  }
  return commitRes.ok || commitRes.status === 409;
}

async function saveChatMessageViaRest(
  uid: string,
  cleanSessionId: string,
  cleanMsgId: string,
  message: ChatMessage,
  sessionFallback?: { title?: string; topic?: string }
): Promise<boolean> {
  const currentUser = auth.currentUser;
  if (!currentUser || currentUser.uid !== uid) return false;

  let idToken: string;
  try {
    idToken = await currentUser.getIdToken();
  } catch {
    return false;
  }

  const safeRole = message.role === 'assistant' ? 'assistant' : 'user';
  const safeText = clampString(String(message.text ?? '') || ' ', 60000);
  const fields: Record<string, unknown> = {
    id: { stringValue: cleanMsgId },
    userId: { stringValue: uid },
    sessionId: { stringValue: cleanSessionId },
    role: { stringValue: safeRole },
    text: { stringValue: safeText },
    isCheckIn: { booleanValue: Boolean(message.isCheckIn) },
  };

  if (message.attachmentLabels && message.attachmentLabels.length > 0) {
    fields.attachmentLabels = {
      arrayValue: {
        values: message.attachmentLabels
          .slice(0, 8)
          .map((label) => ({ stringValue: clampString(label, 160) })),
      },
    };
  }

  if (message.quiz && message.quiz.questions && message.quiz.questions.length > 0) {
    const cleanQuiz = sanitizeQuizForFirestore(message.quiz);
    fields.quiz = {
      mapValue: {
        fields: {
          intro: { stringValue: cleanQuiz.intro },
          questions: {
            arrayValue: {
              values: cleanQuiz.questions.map((q) => ({
                mapValue: {
                  fields: {
                    question: { stringValue: q.question },
                    options: {
                      arrayValue: {
                        values: q.options.map((opt) => ({ stringValue: opt })),
                      },
                    },
                    correctIndex: { integerValue: String(q.correctIndex) },
                    explanation: { stringValue: q.explanation },
                  },
                },
              })),
            },
          },
        },
      },
    };
  }

  const commitWrite = (token: string) =>
    fetch(`${FIRESTORE_REST_BASE}:commit`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        writes: [
          {
            update: {
              name: `${FIRESTORE_DOC_ROOT}/users/${uid}/sessions/${cleanSessionId}/messages/${cleanMsgId}`,
              fields,
            },
            currentDocument: { exists: false },
            updateTransforms: [
              { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
            ],
          },
        ],
      }),
    });

  let commitRes = await commitWrite(idToken);

  if (commitRes.status === 401 || commitRes.status === 403) {
    try {
      idToken = await currentUser.getIdToken(true);
      commitRes = await commitWrite(idToken);
    } catch {
      // Keep original status
    }
  }

  if (commitRes.status === 403) {
    const msgCheckUrl = `${FIRESTORE_REST_BASE}/users/${encodeURIComponent(uid)}/sessions/${encodeURIComponent(cleanSessionId)}/messages/${encodeURIComponent(cleanMsgId)}`;
    const existingMsgRes = await fetch(msgCheckUrl, {
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (existingMsgRes.ok) {
      return true;
    }

    const sessionCheckUrl = `${FIRESTORE_REST_BASE}/users/${encodeURIComponent(uid)}/sessions/${encodeURIComponent(cleanSessionId)}`;
    const parentSessionRes = await fetch(sessionCheckUrl, {
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (parentSessionRes.status === 404) {
      const recreated = await createStudySessionViaRest(
        uid,
        cleanSessionId,
        clampString(String(sessionFallback?.title ?? '').trim() || 'Study Session', 200),
        clampString(String(sessionFallback?.topic ?? '').trim(), 200)
      );
      if (recreated) {
        commitRes = await commitWrite(idToken);
      }
    }
  }

  if (commitRes.status === 403) {
    throw new Error('Missing or insufficient permissions.');
  }
  return commitRes.ok || commitRes.status === 409;
}

function safeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128) || 'id_default';
}

function clampString(val: unknown, max: number): string {
  const str = typeof val === 'string' ? val : String(val ?? '');
  return str.length > max ? str.slice(0, max) : str;
}

function sanitizeQuizForFirestore(quiz: QuizData): QuizData {
  const safeIntro =
    clampString(String(quiz.intro ?? '').trim() || 'Quick review from your study block:', 1000) ||
    'Quick review from your study block:';

  return {
    intro: safeIntro,
    questions: quiz.questions.slice(0, 5).map((q) => {
      const rawOptions = Array.isArray(q.options) ? q.options : ['Yes', 'No'];
      const options = rawOptions
        .slice(0, 5)
        .map((opt) => clampString(String(opt ?? '').trim() || 'Option', 500));
      while (options.length < 2) {
        options.push(options.length === 0 ? 'Yes' : 'No');
      }
      const rawCorrect =
        typeof q.correctIndex === 'number' && Number.isFinite(q.correctIndex)
          ? Math.floor(q.correctIndex)
          : 0;
      const correctIndex =
        rawCorrect >= 0 && rawCorrect < options.length ? rawCorrect : 0;
      return {
        question: clampString(String(q.question ?? '').trim() || 'Review question', 1000),
        options,
        correctIndex,
        explanation: clampString(String(q.explanation ?? ''), 1500),
      };
    }),
  };
}

function tsToMs(value: unknown): number {
  if (value && typeof value === 'object' && 'toMillis' in value) {
    return (value as Timestamp).toMillis();
  }
  return Date.now();
}

export async function ensureUserProfile(
  uid: string,
  displayName: string
): Promise<{ totalCompletedPomodoros: number; totalFocusMinutes: number }> {
  const userPath = `users/${uid}`;
  const ref = doc(db, 'users', uid);
  const cleanName = clampString(displayName.trim() || 'Student', 120);

  if (isSdkChannelDegraded()) {
    try {
      const restProfile = await ensureUserProfileViaRest(uid, cleanName);
      if (restProfile) {
        return restProfile;
      }
    } catch (restErr) {
      if (!isOfflineOrUnavailableError(restErr)) {
        handleFirestoreError(restErr, OperationType.WRITE, userPath);
      }
    }
  }

  try {
    const snap = await withSdkTimeout(getDoc(ref));
    if (!snap.exists()) {
      await withSdkTimeout(
        setDoc(ref, {
          uid,
          displayName: cleanName,
          totalCompletedPomodoros: 0,
          totalFocusMinutes: 0,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
      markSdkChannelHealthy();
      return { totalCompletedPomodoros: 0, totalFocusMinutes: 0 };
    }
    markSdkChannelHealthy();
    const data = snap.data();
    return {
      totalCompletedPomodoros: Number(data.totalCompletedPomodoros || 0),
      totalFocusMinutes: Number(data.totalFocusMinutes || 0),
    };
  } catch (err) {
    if (isOfflineOrUnavailableError(err)) {
      markSdkChannelDegraded();
      try {
        const restProfile = await ensureUserProfileViaRest(uid, cleanName);
        if (restProfile) {
          return restProfile;
        }
      } catch (restErr) {
        if (!isOfflineOrUnavailableError(restErr)) {
          handleFirestoreError(restErr, OperationType.WRITE, userPath);
        }
      }
      console.warn('Firestore client is temporarily offline; using default profile stats until reconnected.');
      return { totalCompletedPomodoros: 0, totalFocusMinutes: 0 };
    }
    handleFirestoreError(err, OperationType.WRITE, userPath);
  }
}

export async function updateUserPomodoroStats(
  uid: string,
  totalCompletedPomodoros: number,
  totalFocusMinutes: number
): Promise<void> {
  const userPath = `users/${uid}`;
  try {
    await withSdkTimeout(
      updateDoc(doc(db, 'users', uid), {
        totalCompletedPomodoros: Math.max(0, Math.min(100000, Math.floor(totalCompletedPomodoros))),
        totalFocusMinutes: Math.max(0, Math.min(10000000, Math.floor(totalFocusMinutes))),
        updatedAt: serverTimestamp(),
      })
    );
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
    if (isOfflineOrUnavailableError(err) || code === 'not-found') {
      console.warn('Skipped Pomodoro stats update:', code || 'offline');
      return;
    }
    handleFirestoreError(err, OperationType.UPDATE, userPath);
  }
}

export async function updateUserDisplayName(
  uid: string,
  displayName: string
): Promise<void> {
  const userPath = `users/${uid}`;
  const cleanName = clampString(displayName.trim() || 'Student', 120);
  try {
    await withSdkTimeout(
      updateDoc(doc(db, 'users', uid), {
        displayName: cleanName,
        updatedAt: serverTimestamp(),
      })
    );
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
    if (isOfflineOrUnavailableError(err) || code === 'not-found') {
      console.warn('Skipped display name sync:', code || 'offline');
      return;
    }
    handleFirestoreError(err, OperationType.UPDATE, userPath);
  }
}

export function subscribeUserSessions(
  uid: string,
  onChange: (sessions: StudySession[]) => void,
  onError?: (err: Error) => void
): () => void {
  const sessionsPath = `users/${uid}/sessions`;
  const q = query(
    collection(db, 'users', uid, 'sessions'),
    where('userId', '==', uid)
  );
  return onSnapshot(
    q,
    (snapshot) => {
      markSdkChannelHealthy();
      const items: StudySession[] = snapshot.docs
        .map((d): StudySession => {
          const data = d.data({ serverTimestamps: 'estimate' });
          return {
            id: String(data.id || d.id),
            title: String(data.title || 'Study Session'),
            topic: String(data.topic || ''),
            completedPomodoros: Number(data.completedPomodoros || 0),
            createdAtMs: tsToMs(data.createdAt),
            updatedAtMs: tsToMs(data.updatedAt),
          };
        })
        .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
      onChange(items);
    },
    (error) => {
      if (isOfflineOrUnavailableError(error)) {
        markSdkChannelDegraded();
        console.warn('Session history listener waiting for Firestore connection.');
        return;
      }
      if (onError) {
        onError(reportFirestoreError(error, OperationType.LIST, sessionsPath));
        return;
      }
      handleFirestoreError(error, OperationType.LIST, sessionsPath);
    }
  );
}

export function subscribeSessionMessages(
  uid: string,
  sessionId: string,
  onChange: (messages: ChatMessage[]) => void,
  onError?: (err: Error) => void
): () => void {
  const messagesPath = `users/${uid}/sessions/${sessionId}/messages`;
  const q = query(
    collection(db, 'users', uid, 'sessions', sessionId, 'messages'),
    where('userId', '==', uid),
    where('sessionId', '==', sessionId)
  );
  return onSnapshot(
    q,
    (snapshot) => {
      markSdkChannelHealthy();
      const items: ChatMessage[] = snapshot.docs
        .map((d): ChatMessage => {
          const data = d.data({ serverTimestamps: 'estimate' });
          return {
            id: String(data.id || d.id),
            role: data.role === 'assistant' ? 'assistant' : 'user',
            text: String(data.text || ''),
            createdAtMs: tsToMs(data.createdAt),
            attachmentLabels: Array.isArray(data.attachmentLabels)
              ? data.attachmentLabels.map(String)
              : undefined,
            isCheckIn: Boolean(data.isCheckIn),
            quiz: data.quiz as QuizData | undefined,
          };
        })
        .sort((a, b) => a.createdAtMs - b.createdAtMs);
      onChange(items);
    },
    (error) => {
      if (isOfflineOrUnavailableError(error)) {
        markSdkChannelDegraded();
        console.warn('Session messages listener waiting for Firestore connection.');
        return;
      }
      if (onError) {
        onError(reportFirestoreError(error, OperationType.LIST, messagesPath));
        return;
      }
      handleFirestoreError(error, OperationType.LIST, messagesPath);
    }
  );
}

export async function createStudySession(
  uid: string,
  sessionId: string,
  title: string,
  topic: string
): Promise<boolean> {
  const cleanId = safeId(sessionId);
  const flightKey = `${uid}/${cleanId}`;
  const existingFlight = inFlightSessionCreations.get(flightKey);
  if (existingFlight) {
    return existingFlight;
  }

  const path = `users/${uid}/sessions/${cleanId}`;
  const sessionRef = doc(db, 'users', uid, 'sessions', cleanId);
  const cleanTitle = clampString(title.trim() || 'Study Session', 200);
  const cleanTopic = clampString(topic.trim(), 200);

  const runCreate = async (): Promise<boolean> => {
    if (isSdkChannelDegraded()) {
      try {
        const synced = await createStudySessionViaRest(uid, cleanId, cleanTitle, cleanTopic);
        if (synced) return true;
      } catch (restErr) {
        if (!isOfflineOrUnavailableError(restErr)) {
          handleFirestoreError(restErr, OperationType.CREATE, path);
        }
        return false;
      }
    }

    const attemptWrite = async () => {
      const snap = await withSdkTimeout(getDocFromServer(sessionRef));
      if (snap.exists()) {
        markSdkChannelHealthy();
        return true;
      }
      await withSdkTimeout(
        setDoc(sessionRef, {
          id: cleanId,
          userId: uid,
          title: cleanTitle,
          topic: cleanTopic,
          completedPomodoros: 0,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
      markSdkChannelHealthy();
      return true;
    };

    try {
      return await attemptWrite();
    } catch (err) {
      if (isOfflineOrUnavailableError(err)) {
        markSdkChannelDegraded();
        try {
          const synced = await createStudySessionViaRest(uid, cleanId, cleanTitle, cleanTopic);
          if (synced) return true;
        } catch (restErr) {
          if (!isOfflineOrUnavailableError(restErr)) {
            handleFirestoreError(restErr, OperationType.CREATE, path);
          }
        }
        console.warn('Firestore client is temporarily offline; session creation will retry when online.');
        return false;
      }
      if (isPermissionDeniedError(err)) {
        await refreshVerifiedIdToken();
        try {
          return await attemptWrite();
        } catch (retryErr) {
          if (isOfflineOrUnavailableError(retryErr)) {
            markSdkChannelDegraded();
            try {
              const synced = await createStudySessionViaRest(uid, cleanId, cleanTitle, cleanTopic);
              if (synced) return true;
            } catch {
              return false;
            }
            return false;
          }
          handleFirestoreError(retryErr, OperationType.CREATE, path);
        }
      }
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  };

  const promise = runCreate().finally(() => {
    if (inFlightSessionCreations.get(flightKey) === promise) {
      inFlightSessionCreations.delete(flightKey);
    }
  });
  inFlightSessionCreations.set(flightKey, promise);
  return promise;
}

export async function updateStudySessionMeta(
  uid: string,
  sessionId: string,
  updates: { title?: string; topic?: string; completedPomodoros?: number }
): Promise<void> {
  const cleanId = safeId(sessionId);
  const path = `users/${uid}/sessions/${cleanId}`;
  const payload: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (typeof updates.title === 'string') {
    payload.title = clampString(updates.title.trim() || 'Study Session', 200);
  }
  if (typeof updates.topic === 'string') {
    payload.topic = clampString(updates.topic.trim(), 200);
  }
  if (typeof updates.completedPomodoros === 'number') {
    payload.completedPomodoros = Math.max(0, Math.min(10000, Math.floor(updates.completedPomodoros)));
  }

  try {
    await withSdkTimeout(updateDoc(doc(db, 'users', uid, 'sessions', cleanId), payload));
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
    if (isOfflineOrUnavailableError(err) || code === 'not-found') {
      console.warn('Skipped session metadata update:', code || 'offline');
      return;
    }
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function saveChatMessage(
  uid: string,
  sessionId: string,
  message: ChatMessage,
  sessionFallback?: { title?: string; topic?: string }
): Promise<void> {
  const cleanSessionId = safeId(sessionId);
  const cleanMsgId = safeId(message.id);
  const flightKey = `${uid}/${cleanSessionId}`;

  return enqueueSessionWrite(flightKey, async () => {
    const pendingSessionCreate = inFlightSessionCreations.get(flightKey);
    if (pendingSessionCreate) {
      await pendingSessionCreate.catch(() => false);
    }

    const path = `users/${uid}/sessions/${cleanSessionId}/messages/${cleanMsgId}`;
    const sessionRef = doc(db, 'users', uid, 'sessions', cleanSessionId);
    const msgRef = doc(db, 'users', uid, 'sessions', cleanSessionId, 'messages', cleanMsgId);

    const safeRole = message.role === 'assistant' ? 'assistant' : 'user';
    const docPayload: Record<string, unknown> = {
      id: cleanMsgId,
      userId: uid,
      sessionId: cleanSessionId,
      role: safeRole,
      text: clampString(String(message.text ?? '') || ' ', 60000),
      isCheckIn: Boolean(message.isCheckIn),
      createdAt: serverTimestamp(),
    };

    if (message.attachmentLabels && message.attachmentLabels.length > 0) {
      docPayload.attachmentLabels = message.attachmentLabels
        .slice(0, 8)
        .map((label) => clampString(label, 160));
    }

    if (message.quiz && message.quiz.questions && message.quiz.questions.length > 0) {
      docPayload.quiz = sanitizeQuizForFirestore(message.quiz);
    }

    if (isSdkChannelDegraded()) {
      try {
        const synced = await saveChatMessageViaRest(
          uid,
          cleanSessionId,
          cleanMsgId,
          message,
          sessionFallback
        );
        if (synced) return;
      } catch (restErr) {
        if (!isOfflineOrUnavailableError(restErr)) {
          handleFirestoreError(restErr, OperationType.CREATE, path);
        }
        console.warn('Firestore is offline; message persistence deferred.');
        return;
      }
    }

    try {
      await withSdkTimeout(setDoc(msgRef, docPayload));
      markSdkChannelHealthy();
    } catch (err) {
      if (isOfflineOrUnavailableError(err)) {
        markSdkChannelDegraded();
        try {
          const synced = await saveChatMessageViaRest(
            uid,
            cleanSessionId,
            cleanMsgId,
            message,
            sessionFallback
          );
          if (synced) return;
        } catch (restErr) {
          if (!isOfflineOrUnavailableError(restErr)) {
            handleFirestoreError(restErr, OperationType.CREATE, path);
          }
        }
        console.warn('Firestore is offline; message persistence deferred.');
        return;
      }

      if (isPermissionDeniedError(err)) {
        await refreshVerifiedIdToken();

        try {
          const existingMsgSnap = await withSdkTimeout(getDocFromServer(msgRef));
          if (existingMsgSnap.exists()) {
            markSdkChannelHealthy();
            return;
          }
        } catch {
          // Continue to check parent session existence
        }

        try {
          const parentSessionSnap = await withSdkTimeout(getDocFromServer(sessionRef));
          if (!parentSessionSnap.exists()) {
            const recreated = await createStudySession(
              uid,
              cleanSessionId,
              sessionFallback?.title || 'Study Session',
              sessionFallback?.topic || ''
            );
            if (!recreated) {
              return;
            }
          }
          await withSdkTimeout(setDoc(msgRef, docPayload));
          markSdkChannelHealthy();
          return;
        } catch (retryErr) {
          if (isOfflineOrUnavailableError(retryErr)) {
            markSdkChannelDegraded();
            try {
              const synced = await saveChatMessageViaRest(
                uid,
                cleanSessionId,
                cleanMsgId,
                message,
                sessionFallback
              );
              if (synced) return;
            } catch (restErr) {
              if (!isOfflineOrUnavailableError(restErr)) {
                handleFirestoreError(restErr, OperationType.CREATE, path);
              }
            }
            console.warn('Firestore is offline during message retry; persistence deferred.');
            return;
          }
          handleFirestoreError(retryErr, OperationType.CREATE, path);
        }
      }

      handleFirestoreError(err, OperationType.CREATE, path);
    }
  });
}

export async function deleteStudySession(uid: string, sessionId: string): Promise<void> {
  const cleanSessionId = safeId(sessionId);
  const messagesCol = collection(db, 'users', uid, 'sessions', cleanSessionId, 'messages');
  const messagesPath = `users/${uid}/sessions/${cleanSessionId}/messages`;
  const sessionPath = `users/${uid}/sessions/${cleanSessionId}`;

  let msgSnap;
  try {
    msgSnap = await getDocs(
      query(messagesCol, where('userId', '==', uid), where('sessionId', '==', cleanSessionId))
    );
  } catch (err) {
    if (isOfflineOrUnavailableError(err)) {
      throw new Error('Cloud connection is currently offline. Please reconnect and try deleting again.');
    }
    handleFirestoreError(err, OperationType.LIST, messagesPath);
  }

  try {
    if (!msgSnap.empty) {
      const docs = msgSnap.docs;
      for (let i = 0; i < docs.length; i += 450) {
        const batch = writeBatch(db);
        docs.slice(i, i + 450).forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
    }
    const sessionRef = doc(db, 'users', uid, 'sessions', cleanSessionId);
    const sessionSnap = await getDoc(sessionRef);
    if (sessionSnap.exists()) {
      await deleteDoc(sessionRef);
    }
  } catch (err) {
    if (isOfflineOrUnavailableError(err)) {
      throw new Error('Cloud connection is currently offline. Please reconnect and try deleting again.');
    }
    handleFirestoreError(err, OperationType.DELETE, sessionPath);
  }
}
