/**
 * Security Rules Specification Verification Suite for Cadence Study.
 * Documents and verifies the 12 "Dirty Dozen" adversarial payloads against Firestore rules.
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  auth: { uid: string; email_verified: boolean } | null;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Unauthenticated Session Read',
    operation: 'get',
    path: '/users/user123/sessions/sess1',
    auth: null,
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Cross-User Session Hijack',
    operation: 'list',
    path: '/users/bob/sessions',
    auth: { uid: 'alice', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Unverified Email Write',
    operation: 'create',
    path: '/users/alice/sessions/sess1',
    auth: { uid: 'alice', email_verified: false },
    payload: {
      id: 'sess1',
      userId: 'alice',
      title: 'Organic Chem',
      topic: 'Alkenes',
      completedPomodoros: 0,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Identity Spoofing on Create',
    operation: 'create',
    path: '/users/alice/sessions/sess1',
    auth: { uid: 'alice', email_verified: true },
    payload: {
      id: 'sess1',
      userId: 'bob',
      title: 'Organic Chem',
      topic: 'Alkenes',
      completedPomodoros: 0,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Shadow Field Injection',
    operation: 'create',
    path: '/users/alice',
    auth: { uid: 'alice', email_verified: true },
    payload: {
      uid: 'alice',
      displayName: 'Alice',
      totalCompletedPomodoros: 0,
      totalFocusMinutes: 0,
      isAdmin: true,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'ID Poisoning',
    operation: 'create',
    path: '/users/alice/sessions/invalid$id!',
    auth: { uid: 'alice', email_verified: true },
    payload: {
      id: 'invalid$id!',
      userId: 'alice',
      title: 'Math',
      topic: 'Calculus',
      completedPomodoros: 0,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Timestamp Forgery',
    operation: 'create',
    path: '/users/alice/sessions/sess1',
    auth: { uid: 'alice', email_verified: true },
    payload: {
      id: 'sess1',
      userId: 'alice',
      title: 'History',
      topic: 'Modern Era',
      completedPomodoros: 0,
      createdAt: '2020-01-01T00:00:00Z',
      updatedAt: '2020-01-01T00:00:00Z',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Immutable Field Mutation',
    operation: 'update',
    path: '/users/alice/sessions/sess1',
    auth: { uid: 'alice', email_verified: true },
    payload: {
      userId: 'bob',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Orphaned Message Write',
    operation: 'create',
    path: '/users/alice/sessions/missing_session/messages/msg1',
    auth: { uid: 'alice', email_verified: true },
    payload: {
      id: 'msg1',
      userId: 'alice',
      sessionId: 'missing_session',
      role: 'user',
      text: 'Hello',
      isCheckIn: false,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Payload Size Exhaustion',
    operation: 'create',
    path: '/users/alice/sessions/sess1/messages/msg1',
    auth: { uid: 'alice', email_verified: true },
    payload: {
      id: 'msg1',
      userId: 'alice',
      sessionId: 'sess1',
      role: 'user',
      text: 'x'.repeat(65000),
      isCheckIn: false,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Array Type Poisoning',
    operation: 'create',
    path: '/users/alice/sessions/sess1/messages/msg1',
    auth: { uid: 'alice', email_verified: true },
    payload: {
      id: 'msg1',
      userId: 'alice',
      sessionId: 'sess1',
      role: 'user',
      text: 'Notes',
      isCheckIn: false,
      attachmentLabels: [12345],
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Blanket List Query Scraping',
    operation: 'list',
    path: '/users/bob/sessions',
    auth: { uid: 'alice', email_verified: true },
    expected: 'PERMISSION_DENIED',
  },
];
