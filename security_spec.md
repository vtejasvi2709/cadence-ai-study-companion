# Security Specification & Payload-First TDD

## 1. Data Invariants
1. **User Isolation**: Every `/users/{userId}`, `/users/{userId}/sessions/{sessionId}`, and `/users/{userId}/sessions/{sessionId}/messages/{messageId}` document is strictly owned by `userId` and only accessible when `request.auth != null && request.auth.uid == userId && request.auth.token.email_verified == true`.
2. **Parent Existence (Master Gate)**: A `ChatMessage` cannot be created unless its parent `StudySession` document exists at `/users/{userId}/sessions/{sessionId}`.
3. **Immutable Ownership & Timestamps**: `uid`, `userId`, `id`, and `createdAt` cannot be modified after creation. All `createdAt` and `updatedAt` timestamps must equal `request.time`.
4. **Strict Bounds & Anti-Shadow Fields**: Every document write must satisfy strict `keys().hasAll(...)` and `keys().hasOnly(...)` checks, bounded string `.size()` limits, bounded array `.size()` limits, and valid ID regexes (`^[a-zA-Z0-9_-]+$`).
5. **No PII Leakage**: Email addresses are not stored in Firestore documents; no blanket `isSignedIn()` reads exist.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated Session Read**: Anonymous client requests `GET /users/user123/sessions/sess1`. Expected: `PERMISSION_DENIED`.
2. **Cross-User Session Hijack**: User A (`uid: alice`) tries to read or list `/users/bob/sessions`. Expected: `PERMISSION_DENIED`.
3. **Unverified Email Write**: Authenticated user with `email_verified: false` tries to create `/users/alice/sessions/sess1`. Expected: `PERMISSION_DENIED`.
4. **Identity Spoofing on Create**: User `alice` creates `/users/alice/sessions/sess1` with `{ userId: "bob" }`. Expected: `PERMISSION_DENIED`.
5. **Shadow / Ghost Field Injection**: User `alice` creates a `UserProfile` with an extra `{ isAdmin: true }` field. Expected: `PERMISSION_DENIED`.
6. **ID Poisoning (Path Variable)**: User `alice` creates `/users/alice/sessions/invalid$id!`. Expected: `PERMISSION_DENIED`.
7. **Timestamp Forgery**: User `alice` creates a `StudySession` with a backdated client timestamp `createdAt: "2020-01-01T00:00:00Z"`. Expected: `PERMISSION_DENIED`.
8. **Immutable Field Mutation**: User `alice` updates `StudySession` attempting to change `createdAt` or `userId`. Expected: `PERMISSION_DENIED`.
9. **Orphaned Message Write**: User `alice` writes to `/users/alice/sessions/nonexistent/messages/msg1`. Expected: `PERMISSION_DENIED`.
10. **Payload Size Exhaustion ("Denial of Wallet")**: User `alice` writes `text` > 60,000 characters on `ChatMessage`. Expected: `PERMISSION_DENIED`.
11. **Array Type Poisoning**: User `alice` writes `attachmentLabels: [12345]` instead of strings. Expected: `PERMISSION_DENIED`.
12. **Blanket List Query Scraping**: User `alice` attempts to query `/users/bob/sessions` without matching `resource.data.userId == request.auth.uid`. Expected: `PERMISSION_DENIED`.
