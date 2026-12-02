import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { VoiceGender } from '../types/study';

export function stripMarkdownForSpeech(markdown: string): string {
  return markdown
    .replace(/```mermaid[\s\S]*?```/gi, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\$\$([\s\S]*?)\$\$/g, ' ')
    .replace(/\$([^$]+)\$/g, '$1')
    .replace(/!\[.*?\]\(.*?\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*_]{3,}\s*$/gm, ' ')
    .replace(/\[[ xX]\]\s*/g, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/\|/g, ' ')
    // Remove keycap emojis, pictographs, flags, variation selectors, and dingbats
    .replace(/[0-9#*]\uFE0F?\u20E3/gu, '')
    .replace(/[\u{1F1E6}-\u{1F1FF}]/gu, '')
    .replace(/[\p{Extended_Pictographic}\u200D\uFE0E\uFE0F]/gu, '')
    .replace(/[\u2600-\u27BF]/gu, '')
    .replace(/=>|→/g, ' ')
    .replace(/≈|≠|≤|≥|±/g, ' ')
    .replace(/[*_`~>#]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface DetectedLanguage {
  lang: string;
  code: string;
  name: string;
}

export function detectLanguageFromScript(text: string): DetectedLanguage {
  let telugu = 0;
  let tamil = 0;
  let hindi = 0;
  let kannada = 0;
  let malayalam = 0;
  let japaneseKana = 0;
  let korean = 0;
  let cjk = 0;
  let arabic = 0;
  let cyrillic = 0;

  for (let i = 0; i < text.length; i++) {
    const cp = text.charCodeAt(i);
    if (cp >= 0x0c00 && cp <= 0x0c7f) telugu++;
    else if (cp >= 0x0b80 && cp <= 0x0bff) tamil++;
    else if (cp >= 0x0900 && cp <= 0x097f) hindi++;
    else if (cp >= 0x0c80 && cp <= 0x0cff) kannada++;
    else if (cp >= 0x0d00 && cp <= 0x0d7f) malayalam++;
    else if ((cp >= 0x3040 && cp <= 0x309f) || (cp >= 0x30a0 && cp <= 0x30ff)) japaneseKana++;
    else if ((cp >= 0xac00 && cp <= 0xd7af) || (cp >= 0x1100 && cp <= 0x11ff)) korean++;
    else if (cp >= 0x4e00 && cp <= 0x9fff) cjk++;
    else if (cp >= 0x0600 && cp <= 0x06ff) arabic++;
    else if (cp >= 0x0400 && cp <= 0x04ff) cyrillic++;
  }

  if (japaneseKana >= 1) {
    return { lang: 'ja-JP', code: 'ja', name: 'Japanese' };
  }

  const max = Math.max(telugu, tamil, hindi, kannada, malayalam, korean, cjk, arabic, cyrillic);
  if (max >= 1) {
    if (max === telugu) return { lang: 'te-IN', code: 'te', name: 'Telugu' };
    if (max === tamil) return { lang: 'ta-IN', code: 'ta', name: 'Tamil' };
    if (max === hindi) return { lang: 'hi-IN', code: 'hi', name: 'Hindi' };
    if (max === kannada) return { lang: 'kn-IN', code: 'kn', name: 'Kannada' };
    if (max === malayalam) return { lang: 'ml-IN', code: 'ml', name: 'Malayalam' };
    if (max === korean) return { lang: 'ko-KR', code: 'ko', name: 'Korean' };
    if (max === cjk) return { lang: 'zh-CN', code: 'zh', name: 'Mandarin Chinese' };
    if (max === arabic) return { lang: 'ar-SA', code: 'ar', name: 'Arabic' };
    if (max === cyrillic) return { lang: 'ru-RU', code: 'ru', name: 'Russian' };
  }

  return { lang: 'auto', code: 'auto', name: 'Auto' };
}

function slicePlainFromSection(fullPlain: string, rawSectionText: string): string {
  const cleanSection = stripMarkdownForSpeech(rawSectionText);
  if (!cleanSection) return fullPlain;
  if (!fullPlain) return cleanSection;

  const exactIdx = fullPlain.indexOf(cleanSection);
  if (exactIdx >= 0) {
    return fullPlain.slice(exactIdx).trim();
  }

  const lowerFull = fullPlain.toLowerCase();
  const lowerSection = cleanSection.toLowerCase();
  const lowerIdx = lowerFull.indexOf(lowerSection);
  if (lowerIdx >= 0) {
    return fullPlain.slice(lowerIdx).trim();
  }

  // Try matching leading prefix or anchor words (handles minor KaTeX/punctuation diffs)
  const words = cleanSection.split(/\s+/).filter((w) => w.length >= 2);
  for (let take = Math.min(words.length, 6); take >= 2; take--) {
    const anchor = words.slice(0, take).join(' ').toLowerCase();
    const idx = lowerFull.indexOf(anchor);
    if (idx >= 0) {
      return fullPlain.slice(idx).trim();
    }
  }

  const shortPrefix = cleanSection.slice(0, 24).trim().toLowerCase();
  if (shortPrefix.length >= 6) {
    const prefixIdx = lowerFull.indexOf(shortPrefix);
    if (prefixIdx >= 0) {
      return fullPlain.slice(prefixIdx).trim();
    }
  }

  return cleanSection;
}

const VOICE_GENDER_STORAGE_KEY = 'cadence_voice_gender';

// Tiny silent WAV (~0.02s) used purely to unlock mobile browser audio autoplay inside a user tap
const SILENT_WAV_DATA_URL =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

export function loadSavedVoiceGender(): VoiceGender {
  if (typeof window === 'undefined') return 'female';
  try {
    const saved = localStorage.getItem(VOICE_GENDER_STORAGE_KEY);
    if (saved === 'male' || saved === 'female') {
      return saved;
    }
  } catch {
    // Ignore storage errors
  }
  return 'female';
}

export function saveVoiceGender(gender: VoiceGender): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(VOICE_GENDER_STORAGE_KEY, gender);
  } catch {
    // Ignore storage errors
  }
}

function base64ToAudioObjectUrl(base64: string, mimeType: string): string {
  const normalized = base64.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
  const binaryString = window.atob(normalized);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: mimeType || 'audio/wav' });
  return URL.createObjectURL(blob);
}

export interface AudioTimeSnapshot {
  currentTime: number;
  duration: number;
}

export function useAudioPlaybackTime(
  subscribeAudioTime: (listener: () => void) => () => void,
  getAudioTimeSnapshot: () => AudioTimeSnapshot
): AudioTimeSnapshot {
  return useSyncExternalStore(
    subscribeAudioTime,
    getAudioTimeSnapshot,
    getAudioTimeSnapshot
  );
}

export function useSpeechSynthesis() {
  const [activeMessageId, setActiveMessageId] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [loadingMessageId, setLoadingMessageId] = useState<string | null>(null);
  const [speechError, setSpeechError] = useState<string | null>(null);
  const [voiceGender, setVoiceGenderState] = useState<VoiceGender>(loadSavedVoiceGender);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const cacheRef = useRef<Map<string, string>>(new Map());
  const voiceGenderRef = useRef<VoiceGender>(voiceGender);
  voiceGenderRef.current = voiceGender;

  const activeMessageIdRef = useRef<string | null>(activeMessageId);
  activeMessageIdRef.current = activeMessageId;
  const loadingMessageIdRef = useRef<string | null>(loadingMessageId);
  loadingMessageIdRef.current = loadingMessageId;

  const timeSnapshotRef = useRef<AudioTimeSnapshot>({ currentTime: 0, duration: 0 });
  const timeListenersRef = useRef<Set<() => void>>(new Set());

  const setAudioTimeState = useCallback((nextCurrentTime: number, nextDuration: number) => {
    const prev = timeSnapshotRef.current;
    if (prev.currentTime === nextCurrentTime && prev.duration === nextDuration) {
      return;
    }
    timeSnapshotRef.current = { currentTime: nextCurrentTime, duration: nextDuration };
    timeListenersRef.current.forEach((listener) => listener());
  }, []);

  const subscribeAudioTime = useCallback((listener: () => void) => {
    timeListenersRef.current.add(listener);
    return () => {
      timeListenersRef.current.delete(listener);
    };
  }, []);

  const getAudioTimeSnapshot = useCallback(() => timeSnapshotRef.current, []);

  const waitResolverRef = useRef<(() => void) | null>(null);

  const isSupported = typeof window !== 'undefined' && typeof Audio !== 'undefined';

  const resolvePendingWaiter = useCallback(() => {
    if (waitResolverRef.current) {
      const resolve = waitResolverRef.current;
      waitResolverRef.current = null;
      resolve();
    }
  }, []);

  const detachAudioListeners = (audio: HTMLAudioElement) => {
    audio.onloadedmetadata = null;
    audio.ondurationchange = null;
    audio.ontimeupdate = null;
    audio.onseeked = null;
    audio.onended = null;
    audio.onerror = null;
    audio.onplay = null;
    audio.onpause = null;
  };

  const getOrCreateAudio = useCallback((): HTMLAudioElement | null => {
    if (!isSupported) return null;
    if (!audioRef.current) {
      audioRef.current = new Audio();
      audioRef.current.preload = 'auto';
    }
    return audioRef.current;
  }, [isSupported]);

  const isUnlockedRef = useRef(false);

  // Call synchronously inside user click/tap handlers before async calls so mobile Safari allows playback
  const unlockAudio = useCallback(() => {
    const audio = getOrCreateAudio();
    if (!audio || isUnlockedRef.current) return;
    isUnlockedRef.current = true;
    try {
      audio.src = SILENT_WAV_DATA_URL;
      audio.muted = true;
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.then === 'function') {
        void playPromise
          .then(() => {
            if (audio.src === SILENT_WAV_DATA_URL) {
              audio.pause();
              audio.currentTime = 0;
            }
            audio.muted = false;
          })
          .catch(() => {
            isUnlockedRef.current = false;
            audio.muted = false;
          });
      } else {
        audio.muted = false;
      }
    } catch {
      isUnlockedRef.current = false;
      audio.muted = false;
    }
  }, [getOrCreateAudio]);

  const stop = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    if (audioRef.current) {
      detachAudioListeners(audioRef.current);
      if (!audioRef.current.paused) {
        audioRef.current.pause();
      }
      try {
        audioRef.current.currentTime = 0;
      } catch {
        // Ignore reset error
      }
    }
    setLoadingMessageId(null);
    setActiveMessageId(null);
    setIsPlaying(false);
    setAudioTimeState(0, 0);
    resolvePendingWaiter();
  }, [resolvePendingWaiter, setAudioTimeState]);

  const setVoiceGender = useCallback(
    (gender: VoiceGender) => {
      voiceGenderRef.current = gender;
      setVoiceGenderState(gender);
      saveVoiceGender(gender);
      setSpeechError(null);
      stop();
    },
    [stop]
  );

  const playAudioUrl = useCallback(
    (messageId: string, audioUrl: string): Promise<void> => {
      const audio = getOrCreateAudio();
      if (!audio) {
        return Promise.resolve();
      }

      detachAudioListeners(audio);
      audio.pause();
      audio.muted = false;
      resolvePendingWaiter();

      setActiveMessageId(messageId);
      setAudioTimeState(0, 0);

      return new Promise<void>((resolve) => {
        waitResolverRef.current = resolve;

        const syncDuration = () => {
          if (Number.isFinite(audio.duration) && audio.duration > 0) {
            setAudioTimeState(timeSnapshotRef.current.currentTime, audio.duration);
          }
        };

        audio.onloadedmetadata = syncDuration;
        audio.ondurationchange = syncDuration;
        audio.ontimeupdate = () => {
          const nextTime = audio.currentTime || 0;
          const nextDur =
            Number.isFinite(audio.duration) && audio.duration > 0
              ? audio.duration
              : timeSnapshotRef.current.duration;
          setAudioTimeState(nextTime, nextDur);
        };
        audio.onseeked = () => {
          setAudioTimeState(audio.currentTime || 0, timeSnapshotRef.current.duration);
        };
        audio.onplay = () => {
          setIsPlaying(true);
        };
        audio.onpause = () => {
          setIsPlaying(false);
        };
        audio.onended = () => {
          detachAudioListeners(audio);
          setIsPlaying(false);
          setAudioTimeState(0, 0);
          setActiveMessageId(null);
          resolvePendingWaiter();
        };
        audio.onerror = () => {
          detachAudioListeners(audio);
          setIsPlaying(false);
          setActiveMessageId(null);
          setAudioTimeState(0, 0);
          console.warn('Audio playback could not start for this clip.');
          resolvePendingWaiter();
        };

        audio.src = audioUrl;
        audio.currentTime = 0;
        setIsPlaying(true);

        void audio.play().catch((playErr) => {
          detachAudioListeners(audio);
          setIsPlaying(false);
          setActiveMessageId(null);
          setAudioTimeState(0, 0);
          const msg = playErr instanceof Error ? playErr.message : '';
          if (!msg.toLowerCase().includes('abort')) {
            console.warn('Audio playback deferred:', msg);
          }
          resolvePendingWaiter();
        });
      });
    },
    [getOrCreateAudio, resolvePendingWaiter, setAudioTimeState]
  );

  const synthesizeAndPlay = useCallback(
    async (
      messageId: string,
      plainText: string,
      langCodeOverride?: string
    ): Promise<void> => {
      if (!plainText) return;

      const activeGender = voiceGenderRef.current;
      const scriptLang = detectLanguageFromScript(plainText);
      const effectiveLangCode =
        scriptLang.code !== 'auto'
          ? scriptLang.code
          : langCodeOverride && langCodeOverride !== 'en' && langCodeOverride !== 'multi'
            ? langCodeOverride
            : scriptLang.code;

      const cacheKey = `cadence_gemini_tts_${activeGender}_${effectiveLangCode}_${plainText}`;
      const cachedUrl = cacheRef.current.get(cacheKey);
      if (cachedUrl) {
        cacheRef.current.delete(cacheKey);
        cacheRef.current.set(cacheKey, cachedUrl);
        await playAudioUrl(messageId, cachedUrl);
        return;
      }

      const controller = new AbortController();
      abortRef.current = controller;
      setLoadingMessageId(messageId);
      let didTimeout = false;
      const timeoutId = window.setTimeout(() => {
        didTimeout = true;
        controller.abort();
      }, 45000);

      try {
        const res = await fetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: plainText,
            voiceGender: activeGender,
            langCode: effectiveLangCode,
          }),
          signal: controller.signal,
        });

        const rawBody = await res.text();
        window.clearTimeout(timeoutId);
        let data: {
          audioBase64?: string;
          mimeType?: string;
          error?: string;
        } = {};
        if (rawBody) {
          try {
            data = JSON.parse(rawBody) as typeof data;
          } catch {
            if (!res.ok) {
              throw new Error(`TTS service error (${res.status}). Please try again.`);
            }
            throw new Error('Unexpected response from voice generator.');
          }
        }

        if (controller.signal.aborted || abortRef.current !== controller) {
          if (abortRef.current === controller) {
            abortRef.current = null;
            setLoadingMessageId(null);
            if (didTimeout) {
              setActiveMessageId(null);
              setIsPlaying(false);
              setSpeechError('Voice generation timed out. Please try again.');
            }
          }
          return;
        }

        if (!res.ok) {
          throw new Error(data.error || 'Gemini voice generation failed.');
        }

        if (!data.audioBase64) {
          throw new Error('No audio data was returned by Gemini TTS.');
        }

        const audioObjectUrl = base64ToAudioObjectUrl(
          data.audioBase64,
          data.mimeType || 'audio/wav'
        );
        if (cacheRef.current.size >= 40) {
          const oldestKey = cacheRef.current.keys().next().value;
          if (oldestKey) {
            const oldestUrl = cacheRef.current.get(oldestKey);
            if (oldestUrl?.startsWith('blob:')) URL.revokeObjectURL(oldestUrl);
            cacheRef.current.delete(oldestKey);
          }
        }
        cacheRef.current.set(cacheKey, audioObjectUrl);
        if (abortRef.current === controller) {
          abortRef.current = null;
          setLoadingMessageId(null);
        }
        await playAudioUrl(messageId, audioObjectUrl);
      } catch (err) {
        window.clearTimeout(timeoutId);
        if ((controller.signal.aborted && !didTimeout) || abortRef.current !== controller) {
          if (abortRef.current === controller) {
            abortRef.current = null;
            setLoadingMessageId(null);
          }
          return;
        }
        abortRef.current = null;
        setLoadingMessageId(null);
        setActiveMessageId(null);
        setIsPlaying(false);
        const msg = didTimeout
          ? 'Voice generation timed out. Please try again.'
          : err instanceof Error && err.message
            ? err.message
            : 'Unable to generate Gemini voice audio right now.';
        setSpeechError(msg);
      }
    },
    [playAudioUrl]
  );

  const speak = useCallback(
    async (messageId: string, markdownText: string) => {
      if (
        activeMessageIdRef.current === messageId ||
        loadingMessageIdRef.current === messageId
      ) {
        stop();
        return;
      }

      stop();
      unlockAudio();
      setSpeechError(null);

      const plainText = stripMarkdownForSpeech(markdownText);
      if (!plainText) return;

      await synthesizeAndPlay(messageId, plainText);
    },
    [stop, unlockAudio, synthesizeAndPlay]
  );

  const speakSegment = useCallback(
    async (messageId: string, fullMarkdownText: string, sectionText: string) => {
      stop();
      unlockAudio();
      setSpeechError(null);

      const fullPlain = stripMarkdownForSpeech(fullMarkdownText);
      const textToSpeak = slicePlainFromSection(fullPlain, sectionText);
      if (!textToSpeak) return;

      await synthesizeAndPlay(messageId, textToSpeak);
    },
    [stop, unlockAudio, synthesizeAndPlay]
  );

  const speakAndWait = useCallback(
    async (messageId: string, markdownText: string, langCodeOverride?: string): Promise<void> => {
      stop();
      setSpeechError(null);
      const plainText = stripMarkdownForSpeech(markdownText);
      if (!plainText) return;
      await synthesizeAndPlay(messageId, plainText, langCodeOverride);
    },
    [stop, synthesizeAndPlay]
  );

  const togglePlayPause = useCallback((messageId: string) => {
    const audio = audioRef.current;
    if (!audio || activeMessageIdRef.current !== messageId || !audio.src) return;
    if (audio.paused) {
      void audio.play().catch(() => {
        // Ignore play errors
      });
    } else {
      audio.pause();
    }
  }, []);

  const seekTo = useCallback(
    (seconds: number) => {
      const audio = audioRef.current;
      if (!audio || !audio.src) return;
      const maxDur =
        Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration
          : timeSnapshotRef.current.duration;
      const clamped = Math.max(0, maxDur > 0 ? Math.min(seconds, maxDur) : seconds);
      try {
        audio.currentTime = clamped;
        setAudioTimeState(clamped, maxDur);
      } catch {
        // Ignore seek errors before metadata settles
      }
    },
    [setAudioTimeState]
  );

  const clearCache = useCallback(() => {
    stop();
    if (audioRef.current) {
      audioRef.current.removeAttribute('src');
      audioRef.current.load();
    }
    for (const url of cacheRef.current.values()) {
      if (url.startsWith('blob:')) {
        URL.revokeObjectURL(url);
      }
    }
    cacheRef.current.clear();
  }, [stop]);

  const clearSpeechError = useCallback(() => {
    setSpeechError(null);
  }, []);

  useEffect(() => {
    const cache = cacheRef.current;
    return () => {
      stop();
      if (audioRef.current) {
        audioRef.current.removeAttribute('src');
      }
      for (const url of cache.values()) {
        if (url.startsWith('blob:')) {
          URL.revokeObjectURL(url);
        }
      }
      cache.clear();
    };
  }, [stop]);

  return {
    isSupported,
    activeMessageId,
    isPlaying,
    speakingMessageId: isPlaying ? activeMessageId : null,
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
    stop,
    clearCache,
    clearSpeechError,
  };
}
