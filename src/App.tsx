import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, sendEmailVerification, signOut, type User } from 'firebase/auth';
import { auth } from './lib/firebase';
import { isWebCryptoAvailable } from './lib/cryptoStorage';
import {
  clearEncryptedChatState,
  clearEncryptedMemories,
  extractClientMemories,
  loadEncryptedChatState,
  loadEncryptedMemories,
  mergeMemories,
  saveEncryptedChatState,
  saveEncryptedMemories,
} from './lib/memoryManager';
import {
  detectImageGenerationIntent,
  extractKeyConcepts,
  parseNaturalStudyIntent,
} from './lib/nlpStudyParser';
import {
  applyThemeToDocument,
  loadSavedTheme,
  saveThemePreference,
} from './lib/theme';
import { getFileBadgeLabel } from './lib/documentExtractor';
import {
  createStudySession,
  deleteStudySession,
  ensureUserProfile,
  saveChatMessage,
  subscribeSessionMessages,
  subscribeUserSessions,
  updateStudySessionMeta,
  updateUserPomodoroStats,
} from './lib/studyStorage';
import { usePomodoroTimer } from './hooks/usePomodoroTimer';
import { useVoiceRecorder } from './hooks/useVoiceRecorder';
import {
  useLiveTalk,
  type LiveSessionContextPayload,
  type LiveTurnResult,
} from './hooks/useLiveTalk';
import { saveVoiceGender, useSpeechSynthesis } from './hooks/useSpeechSynthesis';
import { ErrorBoundary } from './components/ErrorBoundary';
import { TopBar } from './components/TopBar';
import { PomodoroPanel } from './components/PomodoroPanel';
import { ChatWorkspace } from './components/ChatWorkspace';
import { MultimodalComposer } from './components/MultimodalComposer';

const AuthModal = lazy(() =>
  import('./components/AuthModal').then((m) => ({ default: m.AuthModal }))
);
const MemoryModal = lazy(() =>
  import('./components/MemoryModal').then((m) => ({ default: m.MemoryModal }))
);
const ProfileModal = lazy(() =>
  import('./components/ProfileModal').then((m) => ({ default: m.ProfileModal }))
);
const DiagramSketchpad = lazy(() =>
  import('./components/DiagramSketchpad').then((m) => ({ default: m.DiagramSketchpad }))
);
import type {
  AttachmentItem,
  ChatMessage,
  EnergyLevel,
  MemoryCategory,
  MemoryEntry,
  QuizData,
  StudySession,
  ThemeMode,
  TutorPersonality,
} from './types/study';

const INACTIVITY_PREF_KEY = 'cadence_inactivity_minutes';
const TUTOR_PERSONALITY_STORAGE_KEY = 'cadence_tutor_personality';

const VALID_PERSONALITIES: TutorPersonality[] = [
  'coach',
  'socratic',
  'concise',
  'storyteller',
  'mimic',
];

function loadSavedPersonality(): TutorPersonality {
  if (typeof window === 'undefined') return 'coach';
  try {
    const saved = localStorage.getItem(TUTOR_PERSONALITY_STORAGE_KEY);
    if (saved && VALID_PERSONALITIES.includes(saved as TutorPersonality)) {
      return saved as TutorPersonality;
    }
  } catch {
    // ignore storage errors
  }
  return 'coach';
}

function saveTutorPersonality(personality: TutorPersonality): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(TUTOR_PERSONALITY_STORAGE_KEY, personality);
  } catch {
    // ignore storage errors
  }
}

function loadInitialInactivityMinutes(): number {
  try {
    const raw = localStorage.getItem(INACTIVITY_PREF_KEY);
    if (raw !== null) {
      const parsed = Number(raw);
      if ([0, 1, 2, 3, 5].includes(parsed)) return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return 1;
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function revokeMessageAttachmentUrls(list: ChatMessage[]): void {
  for (const msg of list) {
    if (!msg.attachments) continue;
    for (const att of msg.attachments) {
      if (att.previewUrl && att.previewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(att.previewUrl);
      }
    }
  }
}

function deriveTitle(text: string, attachments: AttachmentItem[], topic: string): string {
  if (topic.trim()) return topic.trim().slice(0, 60);
  if (text.trim()) return text.trim().slice(0, 60);
  if (attachments.length > 0) return `Study: ${attachments[0].name}`.slice(0, 60);
  return 'Study Session';
}

function getClientClockContext(): {
  localDateTime: string;
  timeZone: string;
} {
  const now = new Date();
  let timeZone = 'UTC';
  try {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    // Fallback if timezone API is unavailable
  }
  return {
    localDateTime: now.toLocaleString(),
    timeZone,
  };
}

function findLatestEditableImage(
  priorMessages: ChatMessage[],
  currentAttachments?: AttachmentItem[]
): { data?: string; mimeType: string; svgContent?: string } | null {
  const attached = currentAttachments?.find(
    (a) => a.kind === 'image' && typeof a.base64Data === 'string' && a.base64Data.length > 0
  );
  if (attached) {
    return { data: attached.base64Data, mimeType: attached.mimeType || 'image/png' };
  }

  for (let i = priorMessages.length - 1; i >= 0; i -= 1) {
    const msg = priorMessages[i];
    if (msg.generatedImage?.svgContent) {
      return {
        mimeType: 'image/svg+xml',
        svgContent: msg.generatedImage.svgContent,
      };
    }
    if (msg.generatedImage?.base64Data) {
      return {
        data: msg.generatedImage.base64Data,
        mimeType: msg.generatedImage.mimeType || 'image/png',
      };
    }
    const prevAttached = msg.attachments?.find(
      (a) => a.kind === 'image' && typeof a.base64Data === 'string' && a.base64Data.length > 0
    );
    if (prevAttached) {
      return {
        data: prevAttached.base64Data,
        mimeType: prevAttached.mimeType || 'image/png',
      };
    }
  }
  return null;
}

function formatUserFacingError(err: unknown, fallback: string): string {
  if (err instanceof Error) {
    const trimmed = err.message.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed) as { error?: string };
        if (parsed.error) return parsed.error;
      } catch {
        // Fall through
      }
    }
    return trimmed || fallback;
  }
  return fallback;
}

function buildNudgeMessage(
  elapsedMs: number,
  isFocusRunning: boolean,
  energyLevel: EnergyLevel,
  activeTopic: string
): string {
  const elapsedMinutes = Math.max(1, Math.round(elapsedMs / 60000));
  const topicSuffix = activeTopic.trim() ? ` on **${activeTopic.trim()}**` : '';

  if (elapsedMinutes === 1) {
    if (energyLevel === 'tired') {
      return `Hey! 1 minute is already over—still with me? Take it at your own pace, and whenever you're ready we can take one tiny step${topicSuffix}.`;
    }
    if (isFocusRunning) {
      return `Hey! 1 minute is already over—still with me? Your focus timer is ticking, so let's keep the momentum going${topicSuffix}.`;
    }
    return `Hey! 1 minute is already over—still with me? Ready to pick back up${topicSuffix} whenever you are.`;
  }

  const timeLabel = `${elapsedMinutes} minutes`;
  if (energyLevel === 'tired') {
    return `It's been ${timeLabel} since my last message—want to jump back in${topicSuffix}? No pressure if you needed a quick breather.`;
  }
  if (isFocusRunning) {
    return `It's been ${timeLabel} since my last message while your focus block is running—want to jump back in${topicSuffix}?`;
  }
  return `It's been ${timeLabel} since my last message—want to jump back in${topicSuffix}?`;
}

function StudyBuddyApp() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [memoryModalOpen, setMemoryModalOpen] = useState(false);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false);
  const [sketchpadOpen, setSketchpadOpen] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [, setProfileVersion] = useState(0);

  const [sessions, setSessions] = useState<StudySession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>(() => makeId('sess'));
  const [sessionCreatedInCloud, setSessionCreatedInCloud] = useState(false);
  const [activeTopic, setActiveTopic] = useState('');
  const [personality, setPersonality] = useState<TutorPersonality>(loadSavedPersonality);
  const [savedPersonality, setSavedPersonality] = useState<TutorPersonality>(loadSavedPersonality);
  const [energyLevel, setEnergyLevel] = useState<EnergyLevel>('normal');
  const [inactivityMinutes, setInactivityMinutes] = useState<number>(loadInitialInactivityMinutes);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [memories, setMemories] = useState<MemoryEntry[]>([]);
  const [localStorageHydrated, setLocalStorageHydrated] = useState(false);
  const [totalCloudPomodoros, setTotalCloudPomodoros] = useState(0);
  const [totalFocusMinutes, setTotalFocusMinutes] = useState(0);
  const totalCloudPomodorosRef = useRef(totalCloudPomodoros);
  totalCloudPomodorosRef.current = totalCloudPomodoros;
  const totalFocusMinutesRef = useRef(totalFocusMinutes);
  totalFocusMinutesRef.current = totalFocusMinutes;

  const [theme, setTheme] = useState<ThemeMode>(loadSavedTheme);
  const [isSending, setIsSending] = useState(false);
  const [isGeneratingVisual, setIsGeneratingVisual] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  useEffect(() => {
    applyThemeToDocument(theme);
  }, [theme]);

  const handleThemeChange = useCallback((nextTheme: ThemeMode) => {
    saveThemePreference(nextTheme);
    applyThemeToDocument(nextTheme);
    setTheme(nextTheme);
  }, []);

  const isEncrypted = useMemo(() => isWebCryptoAvailable(), []);

  const messagesRef = useRef<ChatMessage[]>(messages);
  messagesRef.current = messages;
  const activeTopicRef = useRef(activeTopic);
  activeTopicRef.current = activeTopic;
  const personalityRef = useRef<TutorPersonality>(personality);
  personalityRef.current = personality;
  const energyLevelRef = useRef<EnergyLevel>(energyLevel);
  energyLevelRef.current = energyLevel;
  const activeSessionIdRef = useRef(activeSessionId);
  activeSessionIdRef.current = activeSessionId;
  const sessionCreatedRef = useRef(sessionCreatedInCloud);
  sessionCreatedRef.current = sessionCreatedInCloud;
  const memoriesRef = useRef<MemoryEntry[]>(memories);
  memoriesRef.current = memories;
  const deletingSessionIdsRef = useRef<Set<string>>(new Set());

  // Real-time inactivity nudge refs (timestamp-driven)
  const awaitingUserReplyRef = useRef(false);
  const lastAssistantMsgAtRef = useRef<number>(0);
  const lastUserActivityAtRef = useRef<number>(0);
  const nudgedForTurnRef = useRef(false);
  const hasInteractedRef = useRef(false);
  const isLiveTalkActiveRef = useRef(false);

  const isCloudSynced = Boolean(user && user.emailVerified);
  const needsEmailVerification = Boolean(user && !user.emailVerified);

  const {
    isSupported: speechSupported,
    activeMessageId: activeAudioMessageId,
    isPlaying: isAudioPlaying,
    loadingMessageId,
    voiceGender,
    speechError,
    subscribeAudioTime,
    getAudioTimeSnapshot,
    setVoiceGender,
    speak,
    speakSegment,
    speakAndWait,
    togglePlayPause,
    seekTo,
    unlockAudio,
    stop: stopSpeech,
    clearCache: clearSpeechCache,
    clearSpeechError,
  } = useSpeechSynthesis();

  const voiceGenderRef = useRef(voiceGender);
  voiceGenderRef.current = voiceGender;
  const [savedVoiceGender, setSavedVoiceGender] = useState(() => voiceGender);
  const lastLiveAssistantMsgIdRef = useRef<string | null>(null);

  const handleSaveTutorPreferences = useCallback(() => {
    saveTutorPersonality(personality);
    saveVoiceGender(voiceGender);
    setSavedPersonality(personality);
    setSavedVoiceGender(voiceGender);
  }, [personality, voiceGender]);

  const {
    isRecording,
    error: recorderError,
    subscribeRecorderStatus,
    getRecorderStatusSnapshot,
    startRecording,
    stopRecording,
    cancelRecording,
    clearError: clearRecorderError,
  } = useVoiceRecorder();

  const markAssistantTurnPosted = useCallback(() => {
    lastAssistantMsgAtRef.current = Date.now();
    awaitingUserReplyRef.current = true;
    nudgedForTurnRef.current = false;
  }, []);

  const handleUserActivity = useCallback(() => {
    hasInteractedRef.current = true;
    lastUserActivityAtRef.current = Date.now();
    nudgedForTurnRef.current = false;
  }, []);

  // Load encrypted long-term memory and encrypted local chat history on mount
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [loadedMemories, loadedChat] = await Promise.all([
          loadEncryptedMemories(),
          loadEncryptedChatState(),
        ]);
        if (!active) return;

        if (loadedMemories.length > 0) {
          setMemories(loadedMemories);
        }

        if (loadedChat && !hasInteractedRef.current && loadedChat.messages.length > 0) {
          const restoredSessionId = loadedChat.sessionId || makeId('sess');
          const restoredTopic = loadedChat.topic || '';
          activeSessionIdRef.current = restoredSessionId;
          activeTopicRef.current = restoredTopic;
          setActiveSessionId(restoredSessionId);
          setActiveTopic(restoredTopic);
          setMessages(loadedChat.messages);
          const lastMsg = loadedChat.messages[loadedChat.messages.length - 1];
          if (lastMsg?.role === 'assistant' && !lastMsg.isNudge) {
            lastAssistantMsgAtRef.current = Date.now();
            awaitingUserReplyRef.current = true;
            nudgedForTurnRef.current = false;
          }
        }
      } finally {
        if (active) setLocalStorageHydrated(true);
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  // Persist local chat state encrypted with AES-GCM during idle frames
  const latestChatPayloadRef = useRef<{
    sessionId: string;
    topic: string;
    messages: ChatMessage[];
  } | null>(null);

  useEffect(() => {
    if (!localStorageHydrated) return;
    if (messages.length === 0 && !activeTopic.trim()) {
      latestChatPayloadRef.current = null;
      return;
    }
    const payload = {
      sessionId: activeSessionId,
      topic: activeTopic,
      messages,
    };
    latestChatPayloadRef.current = payload;

    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };

    if (typeof win.requestIdleCallback === 'function') {
      const idleId = win.requestIdleCallback(
        () => {
          void saveEncryptedChatState(payload);
        },
        { timeout: 2000 }
      );
      return () => {
        win.cancelIdleCallback?.(idleId);
      };
    }

    const timerId = window.setTimeout(() => {
      void saveEncryptedChatState(payload);
    }, 900);
    return () => {
      window.clearTimeout(timerId);
    };
  }, [localStorageHydrated, activeSessionId, activeTopic, messages]);

  useEffect(() => {
    if (!localStorageHydrated) return;
    const flush = () => {
      if (latestChatPayloadRef.current) {
        void saveEncryptedChatState(latestChatPayloadRef.current);
      }
    };
    window.addEventListener('pagehide', flush, { passive: true });
    return () => {
      window.removeEventListener('pagehide', flush);
    };
  }, [localStorageHydrated]);

  useEffect(() => {
    return () => {
      revokeMessageAttachmentUrls(messagesRef.current);
    };
  }, []);

  const handleInactivityMinutesChange = useCallback((mins: number) => {
    setInactivityMinutes(mins);
    nudgedForTurnRef.current = false;
    try {
      localStorage.setItem(INACTIVITY_PREF_KEY, String(mins));
    } catch {
      // ignore storage errors
    }
  }, []);

  const mergeAndSaveMemories = useCallback(
    async (incoming: Array<{ category: MemoryCategory; content: string }>) => {
      if (incoming.length === 0) return;
      const merged = mergeMemories(memoriesRef.current, incoming);
      memoriesRef.current = merged;
      setMemories(merged);
      await saveEncryptedMemories(merged);
    },
    []
  );

  // Triggered automatically when Focus Pomodoro finishes and Break starts
  const handleFocusComplete = useCallback(
    async (
      nextBreakMode: 'shortBreak' | 'longBreak',
      newCompletedCount: number,
      currentSettings: { demoMode: boolean; focusMinutes: number }
    ) => {
      const sessId = activeSessionIdRef.current;
      setIsSending(true);
      setChatError(null);
      awaitingUserReplyRef.current = false;

      try {
        const recentHistory = messagesRef.current
          .filter((m) => !m.isNudge && !m.sendFailed)
          .slice(-14);
        const historyPayload = recentHistory.map((m, idx) => ({
          role: m.role,
          text: m.text,
          attachments: m.attachments?.map((a) => {
            const keepBinary = idx >= recentHistory.length - 2 && a.kind !== 'audio';
            return {
              name: a.name,
              mimeType: a.mimeType,
              kind: a.kind,
              data: keepBinary ? a.base64Data : '',
              extractedText:
                a.extractedText ||
                (keepBinary
                  ? undefined
                  : a.transcript
                    ? `[Spoken audio transcript: ${a.transcript}]`
                    : `[Previously shared ${a.kind}: ${a.name}]`),
            };
          }),
        }));

        const controller = new AbortController();
        const timeoutId = window.setTimeout(() => controller.abort(), 75000);
        let res: Response;
        try {
          res = await fetch('/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
              messages: historyPayload,
              mode: nextBreakMode,
              personality: personalityRef.current,
              energyLevel: energyLevelRef.current,
              activeTopic: activeTopicRef.current,
              extractedConcepts: extractKeyConcepts(messagesRef.current, 6),
              longTermMemory: memoriesRef.current.slice(0, 20).map((m) => ({
                category: m.category,
                content: m.content,
              })),
              completedPomodoros: newCompletedCount,
              isBreakCheckIn: true,
              breakType: nextBreakMode,
              clientClock: getClientClockContext(),
            }),
          });
        } finally {
          window.clearTimeout(timeoutId);
        }

        const rawText = await res.text();
        let data: { text?: string; quiz?: QuizData; error?: string } = {};
        if (rawText) {
          try {
            data = JSON.parse(rawText) as typeof data;
          } catch {
            if (!res.ok) {
              throw new Error(`Break check-in failed (${res.status}).`);
            }
            throw new Error('Unexpected response from break check-in.');
          }
        }
        if (!res.ok) {
          throw new Error(data.error || 'Could not generate break check-in.');
        }

        const checkInMsg: ChatMessage = {
          id: makeId('msg'),
          role: 'assistant',
          text: data.text || 'Nice work completing your focus block!',
          createdAtMs: Date.now(),
          isCheckIn: true,
          quiz: data.quiz as QuizData | undefined,
        };

        const sameSession = activeSessionIdRef.current === sessId;
        if (sameSession) {
          setMessages((prev) => [...prev, checkInMsg]);
          markAssistantTurnPosted();
        }

        if (user && user.emailVerified) {
          try {
            if (sameSession && activeSessionIdRef.current === sessId) {
              let createdOk = sessionCreatedRef.current;
              if (!createdOk) {
                createdOk = await createStudySession(
                  user.uid,
                  sessId,
                  deriveTitle('', [], activeTopicRef.current),
                  activeTopicRef.current
                );
                if (createdOk && activeSessionIdRef.current === sessId) {
                  sessionCreatedRef.current = true;
                  setSessionCreatedInCloud(true);
                }
              }
              if (createdOk && activeSessionIdRef.current === sessId) {
                const sessionFallback = {
                  title: deriveTitle('', [], activeTopicRef.current),
                  topic: activeTopicRef.current,
                };
                await saveChatMessage(user.uid, sessId, checkInMsg, sessionFallback);
                await updateStudySessionMeta(user.uid, sessId, {
                  completedPomodoros: newCompletedCount,
                });
              }
            }
            const nextTotal = totalCloudPomodorosRef.current + 1;
            const addedMins = currentSettings.demoMode ? 1 : currentSettings.focusMinutes;
            const nextMins = totalFocusMinutesRef.current + addedMins;
            totalCloudPomodorosRef.current = nextTotal;
            totalFocusMinutesRef.current = nextMins;
            setTotalCloudPomodoros(nextTotal);
            setTotalFocusMinutes(nextMins);
            await updateUserPomodoroStats(user.uid, nextTotal, nextMins);
          } catch (cloudErr) {
            console.warn('Cloud sync failed for break check-in:', cloudErr);
          }
        }
      } catch (err) {
        if (activeSessionIdRef.current === sessId) {
          const isTimeout = err instanceof DOMException && err.name === 'AbortError';
          setChatError(
            isTimeout
              ? 'Break check-in timed out. Please try again.'
              : formatUserFacingError(err, 'Break check-in could not be generated.')
          );
        }
      } finally {
        setIsSending(false);
      }
    },
    [user, markAssistantTurnPosted]
  );

  const timer = usePomodoroTimer({
    initialCompletedCount: 0,
    onFocusComplete: handleFocusComplete,
  });
  const timerRef = useRef(timer);
  timerRef.current = timer;

  // Real-Time Timestamp-Driven Inactivity Nudge Loop
  useEffect(() => {
    if (inactivityMinutes <= 0) return;

    const interval = window.setInterval(() => {
      if (
        !awaitingUserReplyRef.current ||
        nudgedForTurnRef.current ||
        isSending ||
        isRecording ||
        isLiveTalkActiveRef.current ||
        messagesRef.current.length === 0
      ) {
        return;
      }

      const referenceMs = Math.max(
        lastAssistantMsgAtRef.current,
        lastUserActivityAtRef.current
      );
      if (referenceMs <= 0) return;

      const elapsedMs = Date.now() - referenceMs;
      const thresholdMs = inactivityMinutes * 60 * 1000;
      if (elapsedMs < thresholdMs) return;

      nudgedForTurnRef.current = true;
      awaitingUserReplyRef.current = false;

      const currentTimer = timerRef.current;
      const nudgeMsg: ChatMessage = {
        id: makeId('nudge'),
        role: 'assistant',
        text: buildNudgeMessage(
          elapsedMs,
          currentTimer.isRunning && currentTimer.mode === 'focus',
          energyLevelRef.current,
          activeTopicRef.current
        ),
        createdAtMs: Date.now(),
        isNudge: true,
      };

      setMessages((prev) => [...prev, nudgeMsg]);
    }, 2000);

    return () => window.clearInterval(interval);
  }, [inactivityMinutes, isSending, isRecording]);

  // Firebase Auth listener
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);

      if (nextUser && nextUser.emailVerified) {
        try {
          await nextUser.getIdToken();
          const stats = await ensureUserProfile(
            nextUser.uid,
            nextUser.displayName || nextUser.email?.split('@')[0] || 'Student'
          );
          setTotalCloudPomodoros(stats.totalCompletedPomodoros);
          setTotalFocusMinutes(stats.totalFocusMinutes);
        } catch (err) {
          console.warn('Could not sync user profile:', err);
        }
      }
    });
    return () => unsub();
  }, []);

  // Subscribe to saved study sessions when verified user is signed in
  const userUid = user?.uid ?? null;
  useEffect(() => {
    if (!authReady || !userUid || !isCloudSynced) {
      setSessions([]);
      return;
    }

    const unsub = subscribeUserSessions(
      userUid,
      (loadedSessions) => {
        setSessions(loadedSessions);
      },
      (err) => {
        setChatError(formatUserFacingError(err, 'Could not load your saved study sessions.'));
      }
    );
    return () => unsub();
  }, [authReady, userUid, isCloudSynced]);

  // Subscribe to messages of an existing cloud session
  useEffect(() => {
    if (!authReady || !userUid || !isCloudSynced || !sessionCreatedInCloud) {
      return;
    }

    const unsub = subscribeSessionMessages(
      userUid,
      activeSessionId,
      (loadedMessages) => {
        setMessages((prev) => {
          const localAttachmentsById = new Map<string, AttachmentItem[]>();
          const localGeneratedImagesById = new Map<string, ChatMessage['generatedImage']>();
          prev.forEach((m) => {
            if (m.attachments && m.attachments.length > 0) {
              localAttachmentsById.set(m.id, m.attachments);
            }
            if (m.generatedImage) {
              localGeneratedImagesById.set(m.id, m.generatedImage);
            }
          });
          const merged: ChatMessage[] = loadedMessages.map((m) => ({
            ...m,
            attachments: localAttachmentsById.get(m.id),
            generatedImage: localGeneratedImagesById.get(m.id),
          }));
          const loadedIds = new Set(merged.map((m) => m.id));
          for (const item of prev) {
            if (!loadedIds.has(item.id)) {
              merged.push(item);
            }
          }
          merged.sort((a, b) => a.createdAtMs - b.createdAtMs);
          if (
            merged.length === prev.length &&
            merged.every((m, idx) => {
              const p = prev[idx];
              return (
                p.id === m.id &&
                p.text === m.text &&
                p.role === m.role &&
                p.createdAtMs === m.createdAtMs &&
                p.isCheckIn === m.isCheckIn &&
                p.isNudge === m.isNudge &&
                p.sendFailed === m.sendFailed &&
                p.attachments === m.attachments &&
                p.generatedImage === m.generatedImage &&
                JSON.stringify(p.quiz ?? null) === JSON.stringify(m.quiz ?? null)
              );
            })
          ) {
            return prev;
          }
          return merged;
        });
      },
      (err) => {
        if (deletingSessionIdsRef.current.has(activeSessionId)) {
          return;
        }
        setChatError(formatUserFacingError(err, 'Could not sync session messages.'));
      }
    );

    return () => unsub();
  }, [authReady, userUid, isCloudSynced, activeSessionId, sessionCreatedInCloud]);

  const runBackgroundMemoryExtraction = useCallback(
    async (userMessage: string, assistantMessage: string, topic: string) => {
      try {
        const res = await fetch('/api/extract-memory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            userMessage,
            assistantMessage,
            activeTopic: topic,
          }),
        });
        if (!res.ok) return;
        const data = (await res.json()) as {
          memories?: Array<{ category: MemoryCategory; content: string }>;
        };
        if (Array.isArray(data.memories) && data.memories.length > 0) {
          await mergeAndSaveMemories(data.memories);
        }
      } catch {
        // Silent fail — background extraction must never disrupt studying
      }
    },
    [mergeAndSaveMemories]
  );

  const sendStudyTurn = useCallback(
    async (
      text: string,
      attachments: AttachmentItem[],
      retryMessageId?: string,
      options?: { forceQuiz?: boolean; skipImageGeneration?: boolean }
    ) => {
      stopSpeech();
      clearSpeechError();
      setChatError(null);
      hasInteractedRef.current = true;
      awaitingUserReplyRef.current = false;
      nudgedForTurnRef.current = false;
      lastUserActivityAtRef.current = Date.now();

      // Natural language intent, topic, personality, & energy detection
      const intent = parseNaturalStudyIntent(text);
      let nextTopic = activeTopicRef.current;
      if (intent.detectedTopic) {
        nextTopic = intent.detectedTopic;
        setActiveTopic(intent.detectedTopic);
        activeTopicRef.current = intent.detectedTopic;
        if (user && user.emailVerified && sessionCreatedRef.current) {
          void updateStudySessionMeta(user.uid, activeSessionIdRef.current, {
            topic: intent.detectedTopic,
          }).catch((err) => console.warn('Could not update session topic:', err));
        }
      }

      let nextPersonality = personalityRef.current;
      if (intent.personality) {
        nextPersonality = intent.personality;
        setPersonality(intent.personality);
        personalityRef.current = intent.personality;
      }

      let nextEnergy = energyLevelRef.current;
      if (intent.energyLevel) {
        nextEnergy = intent.energyLevel;
        setEnergyLevel(intent.energyLevel);
        energyLevelRef.current = intent.energyLevel;
      }

      const currentTimer = timerRef.current;
      if (intent.timerAction === 'start') {
        currentTimer.start();
      } else if (intent.timerAction === 'pause') {
        currentTimer.pause();
      } else if (intent.timerAction === 'reset') {
        currentTimer.reset();
      } else if (intent.timerAction === 'shortBreak') {
        currentTimer.switchMode('shortBreak');
      } else if (intent.timerAction === 'longBreak') {
        currentTimer.switchMode('longBreak');
      } else if (intent.timerAction === 'enableDemo' && !currentTimer.settings.demoMode) {
        currentTimer.toggleDemoMode();
      } else if (intent.timerAction === 'disableDemo' && currentTimer.settings.demoMode) {
        currentTimer.toggleDemoMode();
      }

      let targetMsg: ChatMessage;
      let updatedHistory: ChatMessage[];

      if (retryMessageId) {
        const existing = messagesRef.current.find((m) => m.id === retryMessageId);
        const resolvedAttachments = existing?.attachments ?? attachments;
        const resolvedText = (existing?.text ?? text).trim();
        targetMsg = {
          id: existing?.id || retryMessageId,
          role: 'user',
          text:
            resolvedText ||
            (resolvedAttachments.length > 0 ? '' : 'Please help me analyze these study materials.'),
          createdAtMs: Date.now(),
          attachments: resolvedAttachments,
          attachmentLabels:
            existing?.attachmentLabels ??
            resolvedAttachments.map((a) => `${getFileBadgeLabel(a.name, a.kind)}: ${a.name}`),
          sendFailed: false,
          errorReason: undefined,
        };
        updatedHistory = messagesRef.current.map((m) =>
          m.id === retryMessageId ? targetMsg : m
        );
      } else {
        const trimmedText = text.trim();
        targetMsg = {
          id: makeId('msg'),
          role: 'user',
          text:
            trimmedText ||
            (attachments.length > 0 ? '' : 'Please help me analyze these study materials.'),
          createdAtMs: Date.now(),
          attachments,
          attachmentLabels: attachments.map(
            (a) => `${getFileBadgeLabel(a.name, a.kind)}: ${a.name}`
          ),
        };
        updatedHistory = [...messagesRef.current, targetMsg];
      }

      // Instant client-side memory extraction
      const clientExtracted = extractClientMemories(targetMsg.text, nextTopic);
      if (clientExtracted.length > 0) {
        void mergeAndSaveMemories(clientExtracted);
      }

      setMessages(updatedHistory);
      setIsSending(true);

      const priorHistoryForLookup = retryMessageId
        ? updatedHistory.filter((m) => m.id !== retryMessageId)
        : messagesRef.current;
      const editableImage = findLatestEditableImage(
        priorHistoryForLookup,
        targetMsg.attachments
      );
      const hasNonImageDocOrAudio = Boolean(
        targetMsg.attachments?.some((a) => a.kind !== 'image')
      );
      const shouldRequestQuiz = Boolean(options?.forceQuiz || intent.requestQuiz);
      const imageIntent =
        hasNonImageDocOrAudio || shouldRequestQuiz || options?.skipImageGeneration
          ? { isImageRequest: false, mode: 'generate' as const }
          : detectImageGenerationIntent(targetMsg.text, Boolean(editableImage));

      setIsGeneratingVisual(imageIntent.isImageRequest);

      const sessId = activeSessionIdRef.current;

      try {
        let assistantMsg: ChatMessage;

        if (imageIntent.isImageRequest) {
          const controller = new AbortController();
          const timeoutId = window.setTimeout(() => controller.abort(), 75000);
          let res: Response;
          try {
            res = await fetch('/api/generate-image', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: controller.signal,
              body: JSON.stringify({
                prompt: targetMsg.text,
                activeTopic: nextTopic,
                previousImage:
                  imageIntent.mode === 'edit' && editableImage?.data
                    ? { data: editableImage.data, mimeType: editableImage.mimeType }
                    : undefined,
                previousSvg:
                  imageIntent.mode === 'edit' ? editableImage?.svgContent : undefined,
                history: updatedHistory
                  .filter((m) => !m.isNudge && !m.sendFailed && m.id !== targetMsg.id)
                  .slice(-6)
                  .map((m) => ({ role: m.role, text: m.text })),
              }),
            });
          } finally {
            window.clearTimeout(timeoutId);
          }

          const rawText = await res.text();
          let imgData: {
            imageBase64?: string;
            svgContent?: string;
            mimeType?: string;
            text?: string;
            expandedPrompt?: string;
            error?: string;
          } = {};
          if (rawText) {
            try {
              imgData = JSON.parse(rawText) as typeof imgData;
            } catch {
              if (!res.ok) {
                throw new Error(`Visual generation failed (${res.status}). Please retry.`);
              }
              throw new Error('Unexpected response from visual generator.');
            }
          }

          if (!res.ok || (!imgData.imageBase64 && !imgData.svgContent)) {
            throw new Error(imgData.error || 'Unable to generate that visual right now.');
          }

          if (imgData.svgContent) {
            assistantMsg = {
              id: makeId('msg'),
              role: 'assistant',
              text: imgData.text || 'Here is the visual I created for you!',
              createdAtMs: Date.now(),
              generatedImage: {
                base64Data: '',
                mimeType: 'image/svg+xml',
                svgContent: imgData.svgContent,
                prompt: imgData.expandedPrompt || targetMsg.text,
              },
            };
          } else {
            assistantMsg = {
              id: makeId('msg'),
              role: 'assistant',
              text: imgData.text || 'Here is the visual I created for you!',
              createdAtMs: Date.now(),
              generatedImage: {
                base64Data: imgData.imageBase64 || '',
                mimeType: imgData.mimeType || 'image/png',
                prompt: imgData.expandedPrompt || targetMsg.text,
              },
            };
          }
        } else {
          const recentApiSlice = updatedHistory
            .filter((m) => !m.isNudge && !m.sendFailed)
            .slice(-16);
          const apiMessages = recentApiSlice.map((m, idx) => {
            const isLatestTurn = idx === recentApiSlice.length - 1;
            const isRecentVisualTurn = idx >= recentApiSlice.length - 4;
            return {
              role: m.role,
              text: m.text,
              attachments: m.attachments?.map((a) => {
                const keepBinaryData =
                  isLatestTurn || (isRecentVisualTurn && a.kind !== 'audio');
                return {
                  name: a.name,
                  mimeType: a.mimeType
                    ? a.mimeType.split(';')[0].trim().toLowerCase()
                    : a.mimeType,
                  kind: a.kind,
                  data: keepBinaryData ? a.base64Data : '',
                  extractedText:
                    a.extractedText ||
                    (keepBinaryData
                      ? undefined
                      : a.transcript
                        ? `[Spoken audio transcript: ${a.transcript}]`
                        : `[Earlier ${a.kind} attachment: ${a.name}]`),
                };
              }),
            };
          });

          const controller = new AbortController();
          const timeoutId = window.setTimeout(() => controller.abort(), 75000);
          let res: Response;
          try {
            res = await fetch('/api/chat', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: controller.signal,
              body: JSON.stringify({
                messages: apiMessages,
                mode: timerRef.current.mode,
                personality: nextPersonality,
                energyLevel: nextEnergy,
                activeTopic: nextTopic,
                extractedConcepts: extractKeyConcepts(updatedHistory, 6),
                longTermMemory: memoriesRef.current.slice(0, 20).map((m) => ({
                  category: m.category,
                  content: m.content,
                })),
                completedPomodoros: timerRef.current.completedPomodoros,
                isBreakCheckIn: false,
                isQuizRequest: shouldRequestQuiz,
                clientClock: getClientClockContext(),
              }),
            });
          } finally {
            window.clearTimeout(timeoutId);
          }

          const rawText = await res.text();
          let data: { text?: string; quiz?: QuizData; error?: string } = {};
          if (rawText) {
            try {
              data = JSON.parse(rawText) as typeof data;
            } catch {
              if (!res.ok) {
                throw new Error(`Request failed (${res.status}). Please retry.`);
              }
              throw new Error('Unexpected response from study tutor.');
            }
          }

          if (!res.ok) {
            throw new Error(data.error || 'Unable to reach Gemini study tutor.');
          }

          assistantMsg = {
            id: makeId('msg'),
            role: 'assistant',
            text: data.text || 'I received your message—what would you like to explore next?',
            createdAtMs: Date.now(),
            quiz: data.quiz as QuizData | undefined,
          };
        }

        if (activeSessionIdRef.current !== sessId) {
          return;
        }

        setMessages((prev) => [...prev, assistantMsg]);
        markAssistantTurnPosted();

        void runBackgroundMemoryExtraction(targetMsg.text, assistantMsg.text, nextTopic);

        if (user && user.emailVerified) {
          try {
            const sessionFallback = {
              title: deriveTitle(targetMsg.text, targetMsg.attachments || [], nextTopic),
              topic: nextTopic,
            };
            let createdOk = sessionCreatedRef.current;
            if (!createdOk) {
              createdOk = await createStudySession(
                user.uid,
                sessId,
                sessionFallback.title,
                sessionFallback.topic
              );
              if (createdOk && activeSessionIdRef.current === sessId) {
                sessionCreatedRef.current = true;
                setSessionCreatedInCloud(true);
              }
            }
            if (createdOk && activeSessionIdRef.current === sessId) {
              await saveChatMessage(user.uid, sessId, targetMsg, sessionFallback);
              await saveChatMessage(user.uid, sessId, assistantMsg, sessionFallback);
            }
          } catch (cloudErr) {
            console.warn('Cloud sync failed for study turn:', cloudErr);
          }
        }
      } catch (err) {
        const isTimeout = err instanceof DOMException && err.name === 'AbortError';
        const friendlyErr = isTimeout
          ? 'Request timed out. Click Retry to try again.'
          : formatUserFacingError(
              err,
              'Could not send message. Click Retry to try again.'
            );
        setMessages((prev) =>
          prev.map((m) =>
            m.id === targetMsg.id
              ? { ...m, sendFailed: true, errorReason: friendlyErr }
              : m
          )
        );
      } finally {
        setIsGeneratingVisual(false);
        setIsSending(false);
      }
    },
    [
      stopSpeech,
      clearSpeechError,
      user,
      mergeAndSaveMemories,
      markAssistantTurnPosted,
      runBackgroundMemoryExtraction,
    ]
  );

  const getLiveSessionContext = useCallback((): LiveSessionContextPayload => {
    return {
      voiceGender: voiceGenderRef.current,
      mode: timerRef.current.mode,
      personality: personalityRef.current,
      energyLevel: energyLevelRef.current,
      activeTopic: activeTopicRef.current,
      extractedConcepts: extractKeyConcepts(messagesRef.current, 6),
      longTermMemory: memoriesRef.current.slice(0, 20).map((m) => ({
        category: m.category,
        content: m.content,
      })),
      completedPomodoros: timerRef.current.completedPomodoros,
      clientClock: getClientClockContext(),
      messages: messagesRef.current
        .filter((m) => !m.isNudge && !m.sendFailed)
        .slice(-12)
        .map((m) => ({
          role: m.role,
          text: m.text,
        })),
    };
  }, []);

  const commitLiveTurnMessages = useCallback(
    (userTranscript: string, reply: string) => {
      hasInteractedRef.current = true;
      awaitingUserReplyRef.current = false;
      nudgedForTurnRef.current = false;
      lastUserActivityAtRef.current = Date.now();
      setChatError(null);

      const intent = parseNaturalStudyIntent(userTranscript);
      let nextTopic = activeTopicRef.current;
      if (intent.detectedTopic) {
        nextTopic = intent.detectedTopic;
        setActiveTopic(intent.detectedTopic);
        activeTopicRef.current = intent.detectedTopic;
      }
      if (intent.personality) {
        setPersonality(intent.personality);
        personalityRef.current = intent.personality;
      }
      if (intent.energyLevel) {
        setEnergyLevel(intent.energyLevel);
        energyLevelRef.current = intent.energyLevel;
      }

      const userMsg: ChatMessage = {
        id: makeId('msg'),
        role: 'user',
        text: userTranscript,
        createdAtMs: Date.now(),
      };
      const assistantMsg: ChatMessage = {
        id: makeId('msg'),
        role: 'assistant',
        text: reply,
        createdAtMs: Date.now() + 1,
      };
      lastLiveAssistantMsgIdRef.current = assistantMsg.id;

      setMessages((prev) => [...prev, userMsg, assistantMsg]);
      markAssistantTurnPosted();

      const clientExtracted = extractClientMemories(userMsg.text, nextTopic);
      if (clientExtracted.length > 0) {
        void mergeAndSaveMemories(clientExtracted);
      }
      void runBackgroundMemoryExtraction(userMsg.text, assistantMsg.text, nextTopic);

      if (user && user.emailVerified) {
        const sessId = activeSessionIdRef.current;
        void (async () => {
          try {
            const sessionFallback = {
              title: deriveTitle(userMsg.text, [], nextTopic),
              topic: nextTopic,
            };
            let createdOk = sessionCreatedRef.current;
            if (!createdOk) {
              createdOk = await createStudySession(
                user.uid,
                sessId,
                sessionFallback.title,
                sessionFallback.topic
              );
              if (createdOk && activeSessionIdRef.current === sessId) {
                sessionCreatedRef.current = true;
                setSessionCreatedInCloud(true);
              }
            }
            if (createdOk && activeSessionIdRef.current === sessId) {
              await saveChatMessage(user.uid, sessId, userMsg, sessionFallback);
              await saveChatMessage(user.uid, sessId, assistantMsg, sessionFallback);
            }
          } catch (cloudErr) {
            console.warn('Cloud sync failed for Live Talk turn:', cloudErr);
          }
        })();
      }
    },
    [
      user,
      markAssistantTurnPosted,
      mergeAndSaveMemories,
      runBackgroundMemoryExtraction,
    ]
  );

  const handleProcessLiveAudioTurn = useCallback(
    async (
      audioBase64: string,
      mimeType: string,
      signal: AbortSignal
    ): Promise<LiveTurnResult | null> => {
      hasInteractedRef.current = true;
      awaitingUserReplyRef.current = false;
      nudgedForTurnRef.current = false;
      lastUserActivityAtRef.current = Date.now();
      setChatError(null);

      const historyPayload = messagesRef.current
        .filter((m) => !m.isNudge && !m.sendFailed)
        .slice(-12)
        .map((m) => ({
          role: m.role,
          text: m.text,
        }));

      const res = await fetch('/api/live-turn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({
          audioBase64,
          mimeType,
          messages: historyPayload,
          mode: timerRef.current.mode,
          personality: personalityRef.current,
          energyLevel: energyLevelRef.current,
          activeTopic: activeTopicRef.current,
          extractedConcepts: extractKeyConcepts(messagesRef.current, 6),
          longTermMemory: memoriesRef.current.slice(0, 20).map((m) => ({
            category: m.category,
            content: m.content,
          })),
          completedPomodoros: timerRef.current.completedPomodoros,
          clientClock: getClientClockContext(),
        }),
      });

      const rawText = await res.text();
      let data: {
        isSilence?: boolean;
        userTranscript?: string;
        reply?: string;
        detectedLangCode?: string;
        error?: string;
      } = {};
      if (rawText) {
        try {
          data = JSON.parse(rawText) as typeof data;
        } catch {
          if (!res.ok) {
            throw new Error(`Live Talk failed (${res.status}). Please try again.`);
          }
          throw new Error('Unexpected response from Live Talk.');
        }
      }

      if (!res.ok) {
        throw new Error(data.error || 'Unable to process Live Talk audio.');
      }

      const userTranscript = (data.userTranscript || '').trim();
      const reply = (data.reply || '').trim();
      const isSilence = Boolean(data.isSilence) || (!userTranscript && !reply);

      if (isSilence) {
        return {
          isSilence: true,
          userTranscript: '',
          reply: '',
          detectedLangCode: data.detectedLangCode,
        };
      }

      commitLiveTurnMessages(userTranscript, reply);

      return {
        isSilence: false,
        userTranscript,
        reply,
        detectedLangCode: data.detectedLangCode,
      };
    },
    [commitLiveTurnMessages]
  );

  const handleSpeakLiveReply = useCallback(
    async (replyText: string, detectedLangCode?: string) => {
      const msgId = lastLiveAssistantMsgIdRef.current || `live_${Date.now()}`;
      await speakAndWait(msgId, replyText, detectedLangCode);
    },
    [speakAndWait]
  );

  const {
    isActive: isLiveTalkActive,
    status: liveTalkStatus,
    error: liveTalkError,
    subscribeLiveTranscript,
    getLiveTranscriptSnapshot,
    startCall: startLiveTalkCall,
    endCall: endLiveTalk,
    clearError: clearLiveTalkError,
  } = useLiveTalk({
    getLiveSessionContext,
    onLiveTurnComplete: commitLiveTurnMessages,
    onProcessAudioTurn: handleProcessLiveAudioTurn,
    onSpeakReply: handleSpeakLiveReply,
    onStopAudio: stopSpeech,
    onUnlockAudio: unlockAudio,
  });
  isLiveTalkActiveRef.current = isLiveTalkActive;

  const handleStartLiveTalk = useCallback(() => {
    if (isRecording) {
      cancelRecording();
    }
    clearSpeechError();
    clearRecorderError();
    setChatError(null);
    void startLiveTalkCall();
  }, [
    isRecording,
    cancelRecording,
    clearSpeechError,
    clearRecorderError,
    startLiveTalkCall,
  ]);

  const handleSendMessage = useCallback(
    async (text: string, attachments: AttachmentItem[]) => {
      await sendStudyTurn(text, attachments);
    },
    [sendStudyTurn]
  );

  const handleResendMessage = useCallback(
    (msg: ChatMessage) => {
      if (isSending) return;
      if (
        msg.attachmentLabels &&
        msg.attachmentLabels.length > 0 &&
        (!msg.attachments || msg.attachments.length === 0)
      ) {
        return;
      }
      void sendStudyTurn(msg.text, msg.attachments || []);
    },
    [isSending, sendStudyTurn]
  );

  const handleRetryMessage = useCallback(
    (msg: ChatMessage) => {
      if (isSending) return;
      void sendStudyTurn(msg.text, msg.attachments || [], msg.id);
    },
    [isSending, sendStudyTurn]
  );

  const handleClearOrNewSession = useCallback(() => {
    endLiveTalk();
    stopSpeech();
    clearSpeechError();
    setChatError(null);
    revokeMessageAttachmentUrls(messagesRef.current);
    latestChatPayloadRef.current = null;
    setMessages([]);
    setActiveTopic('');
    activeTopicRef.current = '';
    const nextSessionId = makeId('sess');
    activeSessionIdRef.current = nextSessionId;
    setActiveSessionId(nextSessionId);
    sessionCreatedRef.current = false;
    setSessionCreatedInCloud(false);
    awaitingUserReplyRef.current = false;
    nudgedForTurnRef.current = false;
    clearEncryptedChatState();
  }, [endLiveTalk, stopSpeech, clearSpeechError]);

  const handleSelectSession = useCallback(
    (sessionId: string) => {
      endLiveTalk();
      stopSpeech();
      clearSpeechError();
      setChatError(null);
      hasInteractedRef.current = true;
      awaitingUserReplyRef.current = false;
      nudgedForTurnRef.current = false;
      const found = sessions.find((s) => s.id === sessionId);
      if (sessionId !== activeSessionIdRef.current) {
        revokeMessageAttachmentUrls(messagesRef.current);
        latestChatPayloadRef.current = null;
        setMessages([]);
      }
      activeSessionIdRef.current = sessionId;
      setActiveSessionId(sessionId);
      sessionCreatedRef.current = true;
      setSessionCreatedInCloud(true);
      const nextTopic = found?.topic || '';
      setActiveTopic(nextTopic);
      activeTopicRef.current = nextTopic;
    },
    [sessions, endLiveTalk, stopSpeech, clearSpeechError]
  );

  const handleDeleteSession = useCallback(
    async (sessionId: string) => {
      if (!user || !user.emailVerified) return;
      if (deletingSessionIdsRef.current.has(sessionId)) return;
      deletingSessionIdsRef.current.add(sessionId);
      const isDeletingActive = sessionId === activeSessionIdRef.current;
      if (isDeletingActive) {
        sessionCreatedRef.current = false;
        setSessionCreatedInCloud(false);
      }
      try {
        await deleteStudySession(user.uid, sessionId);
        if (sessionId === activeSessionIdRef.current) {
          handleClearOrNewSession();
        }
      } catch (err) {
        if (isDeletingActive && activeSessionIdRef.current === sessionId) {
          sessionCreatedRef.current = true;
          setSessionCreatedInCloud(true);
        }
        setChatError(
          formatUserFacingError(err, 'Unable to delete study session.')
        );
      } finally {
        deletingSessionIdsRef.current.delete(sessionId);
      }
    },
    [user, handleClearOrNewSession]
  );

  const handleDeleteMemory = useCallback(async (id: string) => {
    const next = memoriesRef.current.filter((m) => m.id !== id);
    memoriesRef.current = next;
    setMemories(next);
    await saveEncryptedMemories(next);
  }, []);

  const handleClearAllMemories = useCallback(() => {
    memoriesRef.current = [];
    setMemories([]);
    clearEncryptedMemories();
  }, []);

  const handleResendVerification = useCallback(async () => {
    if (!user) return;
    try {
      await sendEmailVerification(user);
      setChatError(null);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Could not resend verification email.');
    }
  }, [user]);

  const handleRefreshVerification = useCallback(async () => {
    if (!user) return;
    try {
      await user.reload();
      const reloaded = auth.currentUser;
      setUser(reloaded);
      setProfileVersion((v) => v + 1);
      if (reloaded && reloaded.emailVerified) {
        try {
          await reloaded.getIdToken(true);
          const stats = await ensureUserProfile(
            reloaded.uid,
            reloaded.displayName || reloaded.email?.split('@')[0] || 'Student'
          );
          setTotalCloudPomodoros(stats.totalCompletedPomodoros);
          setTotalFocusMinutes(stats.totalFocusMinutes);
        } catch (profileErr) {
          console.warn('Could not sync user profile:', profileErr);
        }
      }
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Could not refresh verification status.');
    }
  }, [user]);

  const handleSignOut = useCallback(async () => {
    try {
      await signOut(auth);
      handleClearOrNewSession();
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Could not sign out.');
    }
  }, [handleClearOrNewSession]);

  const handleRefreshUser = useCallback(async () => {
    if (auth.currentUser) {
      await auth.currentUser.reload();
      setUser(auth.currentUser);
      setProfileVersion((v) => v + 1);
    }
  }, []);

  const handleClearAppCache = useCallback(async (): Promise<{ clearedEntries: number }> => {
    stopSpeech();
    clearSpeechCache();
    let clearedEntries = 0;

    if (typeof window !== 'undefined') {
      if ('caches' in window) {
        try {
          const cacheKeys = await window.caches.keys();
          await Promise.all(cacheKeys.map((k) => window.caches.delete(k)));
          clearedEntries += cacheKeys.length;
        } catch {
          // Ignore CacheStorage errors in restricted contexts
        }
      }
      try {
        if (window.sessionStorage.length > 0) {
          clearedEntries += 1;
        }
        window.sessionStorage.clear();
      } catch {
        // Ignore sessionStorage errors
      }
      try {
        if (window.localStorage.getItem(INACTIVITY_PREF_KEY) !== null) {
          window.localStorage.removeItem(INACTIVITY_PREF_KEY);
          clearedEntries += 1;
        }
      } catch {
        // Ignore localStorage errors
      }
    }

    clearEncryptedChatState();
    setInactivityMinutes(1);
    clearedEntries += 1;
    return { clearedEntries };
  }, [stopSpeech, clearSpeechCache]);

  const handleClearAllLocalData = useCallback(async () => {
    endLiveTalk();
    clearSpeechError();
    clearRecorderError();
    clearLiveTalkError();
    setChatError(null);
    revokeMessageAttachmentUrls(messagesRef.current);
    latestChatPayloadRef.current = null;
    await handleClearAppCache();
    handleClearAllMemories();
    setMessages([]);
    setActiveTopic('');
    activeTopicRef.current = '';
    const nextSessionId = makeId('sess');
    activeSessionIdRef.current = nextSessionId;
    setActiveSessionId(nextSessionId);
    sessionCreatedRef.current = false;
    setSessionCreatedInCloud(false);
    awaitingUserReplyRef.current = false;
    nudgedForTurnRef.current = false;
  }, [
    endLiveTalk,
    clearSpeechError,
    clearRecorderError,
    clearLiveTalkError,
    handleClearAppCache,
    handleClearAllMemories,
  ]);

  const handleStartTimer = useCallback(() => {
    const currentTimer = timerRef.current;
    currentTimer.start();
    if (currentTimer.mode === 'focus' && messagesRef.current.length === 0) {
      const topic = activeTopicRef.current.trim();
      const greetingText = topic
        ? `Focus mode is rolling! Glad to study **${topic}** with you. What part of it would you like to talk through first?`
        : `Focus mode is rolling! What are we studying together in this block? Feel free to chat or drop your notes anytime.`;

      const greetingMsg: ChatMessage = {
        id: makeId('msg'),
        role: 'assistant',
        text: greetingText,
        createdAtMs: Date.now(),
      };
      setMessages([greetingMsg]);
      markAssistantTurnPosted();
    }
  }, [markAssistantTurnPosted]);

  const handleToggleSearch = useCallback(() => setIsSearchOpen((open) => !open), []);
  const handleCloseSearch = useCallback(() => setIsSearchOpen(false), []);
  const handleOpenMemory = useCallback(() => setMemoryModalOpen(true), []);
  const handleCloseMemory = useCallback(() => setMemoryModalOpen(false), []);
  const handleOpenProfile = useCallback(() => setProfileModalOpen(true), []);
  const handleCloseProfile = useCallback(() => setProfileModalOpen(false), []);
  const handleOpenAuth = useCallback(() => setAuthModalOpen(true), []);
  const handleCloseAuth = useCallback(() => setAuthModalOpen(false), []);
  const handleToggleMobilePanel = useCallback(() => setMobilePanelOpen((o) => !o), []);
  const handleCloseMobilePanel = useCallback(() => setMobilePanelOpen(false), []);
  const handleToggleSketchpad = useCallback(() => setSketchpadOpen((o) => !o), []);
  const handleCloseSketchpad = useCallback(() => setSketchpadOpen(false), []);
  const handleTriggerQuiz = useCallback(
    async (promptText: string, attachments: AttachmentItem[]) => {
      await sendStudyTurn(promptText, attachments, undefined, { forceQuiz: true });
    },
    [sendStudyTurn]
  );
  const handleSubmitDiagram = useCallback(
    async (promptText: string, attachment: AttachmentItem) => {
      await sendStudyTurn(promptText, [attachment], undefined, {
        skipImageGeneration: true,
      });
    },
    [sendStudyTurn]
  );
  const handleQuickPrompt = useCallback(
    (prompt: string) => {
      void handleSendMessage(prompt, []);
    },
    [handleSendMessage]
  );
  const handleDeleteMemoryById = useCallback(
    (id: string) => {
      void handleDeleteMemory(id);
    },
    [handleDeleteMemory]
  );
  const handleDismissChatError = useCallback(() => {
    setChatError(null);
    clearSpeechError();
  }, [clearSpeechError]);

  return (
    <div className="h-dvh flex flex-col bg-slate-50 dark:bg-slate-950 overflow-hidden overflow-x-hidden">
      <TopBar
        mode={timer.mode}
        subscribeTick={timer.subscribeTick}
        getSecondsSnapshot={timer.getSecondsSnapshot}
        isRunning={timer.isRunning}
        isSearchOpen={isSearchOpen}
        onToggleSearch={handleToggleSearch}
        onStartTimer={handleStartTimer}
        onPauseTimer={timer.pause}
        onToggleMobilePanel={handleToggleMobilePanel}
        onClearSession={handleClearOrNewSession}
      />

      <div className="flex-1 flex min-h-0 overflow-hidden">
        <PomodoroPanel
          mode={timer.mode}
          subscribeTick={timer.subscribeTick}
          getSecondsSnapshot={timer.getSecondsSnapshot}
          totalSeconds={timer.totalSeconds}
          isRunning={timer.isRunning}
          completedPomodoros={timer.completedPomodoros}
          settings={timer.settings}
          sessions={sessions}
          activeSessionId={activeSessionId}
          isAuthenticated={isCloudSynced}
          isOpenMobile={mobilePanelOpen}
          personality={personality}
          savedPersonality={savedPersonality}
          voiceGender={voiceGender}
          savedVoiceGender={savedVoiceGender}
          theme={theme}
          onThemeChange={handleThemeChange}
          inactivityMinutes={inactivityMinutes}
          onInactivityMinutesChange={handleInactivityMinutesChange}
          onPersonalityChange={setPersonality}
          onVoiceGenderChange={setVoiceGender}
          onSaveTutorPreferences={handleSaveTutorPreferences}
          onCloseMobile={handleCloseMobilePanel}
          onStart={handleStartTimer}
          onPause={timer.pause}
          onReset={timer.reset}
          onSkipPhase={timer.skipPhase}
          onSwitchMode={timer.switchMode}
          onToggleDemoMode={timer.toggleDemoMode}
          onUpdateDurations={timer.updateDurations}
          onNewSession={handleClearOrNewSession}
          onSelectSession={handleSelectSession}
          onDeleteSession={handleDeleteSession}
          energyLevel={energyLevel}
          onEnergyChange={setEnergyLevel}
          memoryCount={memories.length}
          isEncrypted={isEncrypted}
          onOpenMemory={handleOpenMemory}
          user={user}
          onOpenProfile={handleOpenProfile}
          onOpenAuth={handleOpenAuth}
        />

        <main className="flex-1 flex flex-col min-w-0 min-h-0 bg-slate-50 dark:bg-slate-950">
          <ChatWorkspace
            messages={messages}
            mode={timer.mode}
            activeTopic={activeTopic}
            isSending={isSending}
            isGeneratingVisual={isGeneratingVisual}
            errorMessage={chatError || speechError}
            activeAudioMessageId={activeAudioMessageId}
            isAudioPlaying={isAudioPlaying}
            subscribeAudioTime={subscribeAudioTime}
            getAudioTimeSnapshot={getAudioTimeSnapshot}
            loadingMessageId={loadingMessageId}
            speechSupported={speechSupported}
            needsEmailVerification={needsEmailVerification}
            isSearchOpen={isSearchOpen}
            onCloseSearch={handleCloseSearch}
            onResendVerification={handleResendVerification}
            onRefreshVerification={handleRefreshVerification}
            onSpeakMessage={speak}
            onSpeakSection={speakSegment}
            onTogglePlayPause={togglePlayPause}
            onSeekAudio={seekTo}
            onQuickPrompt={handleQuickPrompt}
            onResendMessage={handleResendMessage}
            onRetryMessage={handleRetryMessage}
            onDismissError={handleDismissChatError}
          />

          <MultimodalComposer
            isSending={isSending}
            isRecording={isRecording}
            subscribeRecorderStatus={subscribeRecorderStatus}
            getRecorderStatusSnapshot={getRecorderStatusSnapshot}
            recorderError={recorderError}
            isLiveTalkActive={isLiveTalkActive}
            liveTalkStatus={liveTalkStatus}
            subscribeLiveTranscript={subscribeLiveTranscript}
            getLiveTranscriptSnapshot={getLiveTranscriptSnapshot}
            liveTalkError={liveTalkError}
            hasStudyContext={messages.length > 0 || activeTopic.trim().length > 0}
            isSketchpadOpen={sketchpadOpen}
            onUserActivity={handleUserActivity}
            onStartRecording={startRecording}
            onStopAndAttachRecording={stopRecording}
            onCancelRecording={cancelRecording}
            onClearRecorderError={clearRecorderError}
            onStartLiveTalk={handleStartLiveTalk}
            onEndLiveTalk={endLiveTalk}
            onClearLiveTalkError={clearLiveTalkError}
            onToggleSketchpad={handleToggleSketchpad}
            onTriggerQuiz={handleTriggerQuiz}
            onSend={handleSendMessage}
          />
        </main>
      </div>

      <Suspense fallback={null}>
        {sketchpadOpen && (
          <DiagramSketchpad
            isOpen={sketchpadOpen}
            isSending={isSending}
            onClose={handleCloseSketchpad}
            onSubmitDiagram={handleSubmitDiagram}
          />
        )}

        {authModalOpen && <AuthModal isOpen={authModalOpen} onClose={handleCloseAuth} />}

        {memoryModalOpen && (
          <MemoryModal
            isOpen={memoryModalOpen}
            memories={memories}
            isEncrypted={isEncrypted}
            onClose={handleCloseMemory}
            onDeleteMemory={handleDeleteMemoryById}
            onClearAllMemories={handleClearAllMemories}
          />
        )}

        {profileModalOpen && (
          <ProfileModal
            isOpen={profileModalOpen}
            user={user}
            totalCompletedPomodoros={totalCloudPomodoros}
            totalFocusMinutes={totalFocusMinutes}
            memoryCount={memories.length}
            onClose={handleCloseProfile}
            onOpenAuth={handleOpenAuth}
            onSignOut={handleSignOut}
            onUserUpdated={handleRefreshUser}
            onResendVerification={handleResendVerification}
            onRefreshVerification={handleRefreshVerification}
            onClearCache={handleClearAppCache}
            onClearAllLocalData={handleClearAllLocalData}
          />
        )}
      </Suspense>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <StudyBuddyApp />
    </ErrorBoundary>
  );
}
