import {
  clearEncryptedLocal,
  decryptFromLocal,
  encryptAndStoreLocal,
} from './cryptoStorage';
import type { ChatMessage, MemoryCategory, MemoryEntry } from '../types/study';

export const ENCRYPTED_MEMORY_KEY = 'cadence_encrypted_memory_v1';
export const ENCRYPTED_CHAT_KEY = 'cadence_encrypted_chat_v1';

export interface EncryptedLocalChatState {
  sessionId: string;
  topic: string;
  messages: ChatMessage[];
  dismissedConcepts?: string[];
  updatedAtMs: number;
}

export function extractClientMemories(
  userText: string,
  activeTopic: string
): Array<{ category: MemoryCategory; content: string }> {
  const results: Array<{ category: MemoryCategory; content: string }> = [];
  const trimmed = userText.trim();
  if (!trimmed) return results;

  if (activeTopic.trim()) {
    results.push({
      category: 'topic',
      content: activeTopic.trim().slice(0, 120),
    });
  }

  const weakPatterns = [
    /(?:i struggle with|i'm weak at|i am weak at|i keep forgetting|confused about|trouble understanding|hard time with)\s+([^.!?\n]{3,110})/i,
  ];
  for (const re of weakPatterns) {
    const m = trimmed.match(re);
    if (m?.[1]) {
      results.push({
        category: 'weak_area',
        content: m[1].trim().slice(0, 140),
      });
    }
  }

  const goalPatterns = [
    /(?:my goal is|i want to master|i want to learn|i'm aiming to|i am aiming to|trying to achieve)\s+([^.!?\n]{3,110})/i,
  ];
  for (const re of goalPatterns) {
    const m = trimmed.match(re);
    if (m?.[1]) {
      results.push({
        category: 'goal',
        content: m[1].trim().slice(0, 140),
      });
    }
  }

  const prefPatterns = [
    /(?:i prefer|i learn best with|explain with|please use)\s+([^.!?\n]{3,110})/i,
  ];
  for (const re of prefPatterns) {
    const m = trimmed.match(re);
    if (m?.[1]) {
      results.push({
        category: 'preference',
        content: m[1].trim().slice(0, 140),
      });
    }
  }

  const contextPatterns = [
    /(?:i am a|i'm a|i work as|my background is in)\s+([^.!?\n]{3,110})/i,
  ];
  for (const re of contextPatterns) {
    const m = trimmed.match(re);
    if (m?.[1]) {
      results.push({
        category: 'context',
        content: m[1].trim().slice(0, 140),
      });
    }
  }

  return results;
}

export function mergeMemories(
  existing: MemoryEntry[],
  incoming: Array<{ category: MemoryCategory; content: string }>
): MemoryEntry[] {
  const now = Date.now();
  const next = [...existing];

  for (const item of incoming) {
    const clean = item.content.trim().slice(0, 160);
    if (clean.length < 3) continue;

    const norm = clean.toLowerCase();
    const existingIdx = next.findIndex(
      (e) =>
        e.category === item.category &&
        (e.content.toLowerCase() === norm ||
          e.content.toLowerCase().includes(norm) ||
          norm.includes(e.content.toLowerCase()))
    );

    if (existingIdx >= 0) {
      next[existingIdx] = {
        ...next[existingIdx],
        content: clean.length >= next[existingIdx].content.length ? clean : next[existingIdx].content,
        updatedAtMs: now,
      };
    } else {
      next.unshift({
        id: `mem_${now}_${Math.random().toString(36).slice(2, 7)}`,
        category: item.category,
        content: clean,
        updatedAtMs: now,
      });
    }
  }

  return next
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
    .slice(0, 40);
}

export async function loadEncryptedMemories(): Promise<MemoryEntry[]> {
  const data = await decryptFromLocal<MemoryEntry[]>(ENCRYPTED_MEMORY_KEY);
  return Array.isArray(data) ? data : [];
}

export async function saveEncryptedMemories(memories: MemoryEntry[]): Promise<boolean> {
  return encryptAndStoreLocal(ENCRYPTED_MEMORY_KEY, memories);
}

export function clearEncryptedMemories(): void {
  clearEncryptedLocal(ENCRYPTED_MEMORY_KEY);
}

export async function loadEncryptedChatState(): Promise<EncryptedLocalChatState | null> {
  return decryptFromLocal<EncryptedLocalChatState>(ENCRYPTED_CHAT_KEY);
}

let lastChatFingerprint = '';

export async function saveEncryptedChatState(state: {
  sessionId: string;
  topic: string;
  messages: ChatMessage[];
  dismissedConcepts?: string[];
}): Promise<boolean> {
  const recent = state.messages.slice(-40);
  const lastMsg = recent[recent.length - 1];
  const fingerprint = `${state.sessionId}|${state.topic}|${recent.length}|${lastMsg?.id || ''}|${lastMsg?.text.length || 0}|${Boolean(lastMsg?.generatedImage)}|${lastMsg?.generatedImage?.svgContent?.length || 0}|${Boolean(lastMsg?.sendFailed)}|${(state.dismissedConcepts || []).join(',')}`;
  if (fingerprint === lastChatFingerprint) {
    return true;
  }

  let latestRasterIdx = -1;
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    if (recent[i].generatedImage?.base64Data) {
      latestRasterIdx = i;
      break;
    }
  }

  // Strip heavy base64 attachments; keep lightweight SVGs and at most the latest raster visual
  const buildSnapshot = (includeLatestImage: boolean): ChatMessage[] =>
    recent.map((m, idx) => {
      const img = m.generatedImage;
      const keepSvg =
        includeLatestImage && img?.svgContent && img.svgContent.length <= 200_000;
      const keepRaster =
        includeLatestImage &&
        idx === latestRasterIdx &&
        img?.base64Data &&
        img.base64Data.length <= 1_400_000;
      return {
        id: m.id,
        role: m.role,
        text: m.text,
        createdAtMs: m.createdAtMs,
        attachmentLabels: m.attachmentLabels,
        generatedImage: keepSvg || keepRaster ? img : undefined,
        isCheckIn: m.isCheckIn,
        isNudge: m.isNudge,
        quiz: m.quiz,
      };
    });

  const storedWithImage = await encryptAndStoreLocal<EncryptedLocalChatState>(ENCRYPTED_CHAT_KEY, {
    sessionId: state.sessionId,
    topic: state.topic,
    messages: buildSnapshot(true),
    dismissedConcepts: state.dismissedConcepts,
    updatedAtMs: Date.now(),
  });
  if (storedWithImage || latestRasterIdx === -1) {
    if (storedWithImage) lastChatFingerprint = fingerprint;
    return storedWithImage;
  }

  const storedWithoutImage = await encryptAndStoreLocal<EncryptedLocalChatState>(ENCRYPTED_CHAT_KEY, {
    sessionId: state.sessionId,
    topic: state.topic,
    messages: buildSnapshot(false),
    dismissedConcepts: state.dismissedConcepts,
    updatedAtMs: Date.now(),
  });
  if (storedWithoutImage) lastChatFingerprint = fingerprint;
  return storedWithoutImage;
}

export function clearEncryptedChatState(): void {
  lastChatFingerprint = '';
  clearEncryptedLocal(ENCRYPTED_CHAT_KEY);
}
