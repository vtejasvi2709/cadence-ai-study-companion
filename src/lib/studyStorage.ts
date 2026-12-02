import {
  collection,
  deleteDoc,
  doc,
  getDoc,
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
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import type { ChatMessage, QuizData, StudySession } from '../types/study';

const FIRESTORE_DOC_ROOT = `projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents`;
const FIRESTORE_REST_BASE = `https://firestore.googleapis.com/v1/${FIRESTORE_DOC_ROOT}`;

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
  const res = await fetch(docUrl, {
    headers: { Authorization: `Bearer ${idToken}` },
  });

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
    const commitRes = await fetch(`${FIRESTORE_REST_BASE}:commit`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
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
  const checkRes = await fetch(docUrl, {
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (checkRes.ok) {
    return true;
  }
  if (checkRes.status === 403) {
    throw new Error('Missing or insufficient permissions.');
  }

  const commitRes = await fetch(`${FIRESTORE_REST_BASE}:commit`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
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

  if (commitRes.status === 403) {
    throw new Error('Missing or insufficient permissions.');
  }
  return commitRes.ok || commitRes.status === 409;
}

async function saveChatMessageViaRest(
  uid: string,
  cleanSessionId: string,
  cleanMsgId: string,
  message: ChatMessage
): Promise<boolean> {
  const currentUser = auth.currentUser;
  if (!currentUser || currentUser.uid !== uid) return false;

  let idToken: string;
  try {
    idToken = await currentUser.getIdToken();
  } catch {
    return false;
  }

  const fields: Record<string, unknown> = {
    id: { stringValue: cleanMsgId },
    userId: { stringValue: uid },
    sessionId: { stringValue: cleanSessionId },
    role: { stringValue: message.role },
    text: { stringValue: clampString(message.text || ' ', 60000) },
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

  const commitRes = await fetch(`${FIRESTORE_REST_BASE}:commit`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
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

  if (commitRes.status === 403) {
    throw new Error('Missing or insufficient permissions.');
  }
  return commitRes.ok || commitRes.status === 409;
}

function safeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128) || 'id_default';
}

function clampString(val: string, max: number): string {
  return val.length > max ? val.slice(0, max) : val;
}

function sanitizeQuizForFirestore(quiz: QuizData): QuizData {
  return {
    intro: clampString(quiz.intro || 'Quick review from your study block:', 1000),
    questions: quiz.questions.slice(0, 2).map((q) => {
      const options = (q.options || ['Yes', 'No'])
        .slice(0, 5)
        .map((opt) => clampString(String(opt), 500));
      if (options.length < 2) {
        options.push('Review notes');
      }
      const correctIndex =
        typeof q.correctIndex === 'number' && q.correctIndex >= 0 && q.correctIndex < options.length
          ? q.correctIndex
          : 0;
      return {
        question: clampString(q.question || 'Review question', 1000),
        options,
        correctIndex,
        explanation: clampString(q.explanation || '', 1500),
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
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid,
        displayName: cleanName,
        totalCompletedPomodoros: 0,
        totalFocusMinutes: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return { totalCompletedPomodoros: 0, totalFocusMinutes: 0 };
    }
    const data = snap.data();
    return {
      totalCompletedPomodoros: Number(data.totalCompletedPomodoros || 0),
      totalFocusMinutes: Number(data.totalFocusMinutes || 0),
    };
  } catch (err) {
    if (isOfflineOrUnavailableError(err)) {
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
    await updateDoc(doc(db, 'users', uid), {
      totalCompletedPomodoros: Math.max(0, Math.min(100000, Math.floor(totalCompletedPomodoros))),
      totalFocusMinutes: Math.max(0, Math.min(10000000, Math.floor(totalFocusMinutes))),
      updatedAt: serverTimestamp(),
    });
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
    await updateDoc(doc(db, 'users', uid), {
      displayName: cleanName,
      updatedAt: serverTimestamp(),
    });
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
  onChange: (sessions: StudySession[]) => void
): () => void {
  const sessionsPath = `users/${uid}/sessions`;
  const q = query(
    collection(db, 'users', uid, 'sessions'),
    where('userId', '==', uid)
  );
  return onSnapshot(
    q,
    (snapshot) => {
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
        console.warn('Session history listener waiting for Firestore connection.');
        return;
      }
      handleFirestoreError(error, OperationType.LIST, sessionsPath);
    }
  );
}

export function subscribeSessionMessages(
  uid: string,
  sessionId: string,
  onChange: (messages: ChatMessage[]) => void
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
        console.warn('Session messages listener waiting for Firestore connection.');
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
  const path = `users/${uid}/sessions/${cleanId}`;
  const sessionRef = doc(db, 'users', uid, 'sessions', cleanId);
  const cleanTitle = clampString(title.trim() || 'Study Session', 200);
  const cleanTopic = clampString(topic.trim(), 200);
  try {
    const snap = await getDoc(sessionRef);
    if (snap.exists()) {
      return true;
    }
    await setDoc(sessionRef, {
      id: cleanId,
      userId: uid,
      title: cleanTitle,
      topic: cleanTopic,
      completedPomodoros: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return true;
  } catch (err) {
    if (isOfflineOrUnavailableError(err)) {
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
    handleFirestoreError(err, OperationType.CREATE, path);
  }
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
    await updateDoc(doc(db, 'users', uid, 'sessions', cleanId), payload);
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
  message: ChatMessage
): Promise<void> {
  const cleanSessionId = safeId(sessionId);
  const cleanMsgId = safeId(message.id);
  const path = `users/${uid}/sessions/${cleanSessionId}/messages/${cleanMsgId}`;

  const docPayload: Record<string, unknown> = {
    id: cleanMsgId,
    userId: uid,
    sessionId: cleanSessionId,
    role: message.role,
    text: clampString(message.text || ' ', 60000),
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

  try {
    await setDoc(
      doc(db, 'users', uid, 'sessions', cleanSessionId, 'messages', cleanMsgId),
      docPayload
    );
  } catch (err) {
    if (isOfflineOrUnavailableError(err)) {
      try {
        const synced = await saveChatMessageViaRest(uid, cleanSessionId, cleanMsgId, message);
        if (synced) return;
      } catch (restErr) {
        if (!isOfflineOrUnavailableError(restErr)) {
          handleFirestoreError(restErr, OperationType.CREATE, path);
        }
      }
      console.warn('Firestore is offline; message persistence deferred.');
      return;
    }
    handleFirestoreError(err, OperationType.CREATE, path);
  }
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
