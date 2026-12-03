import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { EnergyLevel, PomodoroMode, TutorPersonality, VoiceGender } from '../types/study';

export type LiveTalkStatus = 'idle' | 'listening' | 'thinking' | 'speaking';

export function useLiveTalkTranscript(
  subscribe: (listener: () => void) => () => void,
  getSnapshot: () => string
): string {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export interface LiveTurnResult {
  isSilence: boolean;
  userTranscript: string;
  reply: string;
  detectedLangCode?: string;
}

export interface LiveSessionContextPayload {
  voiceGender: VoiceGender;
  mode: PomodoroMode;
  personality: TutorPersonality;
  energyLevel: EnergyLevel;
  activeTopic: string;
  extractedConcepts: string[];
  longTermMemory: Array<{ category: string; content: string }>;
  completedPomodoros: number;
  clientClock: { localDateTime: string; timeZone: string };
  messages: Array<{ role: 'user' | 'assistant'; text: string }>;
}

interface UseLiveTalkOptions {
  getLiveSessionContext?: () => LiveSessionContextPayload;
  onLiveTurnComplete?: (userTranscript: string, reply: string) => void;
  onProcessAudioTurn: (
    audioBase64: string,
    mimeType: string,
    signal: AbortSignal
  ) => Promise<LiveTurnResult | null>;
  onSpeakReply: (replyText: string, detectedLangCode?: string) => Promise<void>;
  onStopAudio: () => void;
  onUnlockAudio: () => void;
}

const OUTPUT_SAMPLE_RATE = 24000;
const INPUT_TARGET_SAMPLE_RATE = 16000;
const SILENCE_HANGOVER_MS = 950;
const MAX_FALLBACK_TURN_MS = 45000;
const RMS_POLL_INTERVAL_MS = 60;
const WORKLET_PROCESSOR_NAME = 'cadence-mic-capture-processor';

const WORKLET_MODULE_SOURCE = `
class CadenceMicCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = new Float32Array(2048);
    this._offset = 0;
  }
  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0] || input[0].length === 0) return true;
    const ch = input[0];
    let pos = 0;
    while (pos < ch.length) {
      const remaining = this._buffer.length - this._offset;
      const copyLen = Math.min(remaining, ch.length - pos);
      this._buffer.set(ch.subarray(pos, pos + copyLen), this._offset);
      this._offset += copyLen;
      pos += copyLen;
      if (this._offset >= this._buffer.length) {
        const out = this._buffer;
        this.port.postMessage(out, [out.buffer]);
        this._buffer = new Float32Array(2048);
        this._offset = 0;
      }
    }
    return true;
  }
}
registerProcessor('${WORKLET_PROCESSOR_NAME}', CadenceMicCaptureProcessor);
`;

const workletLoadedContexts = new WeakSet<AudioContext>();
const workletLoadingPromises = new WeakMap<AudioContext, Promise<void>>();

async function ensureMicWorkletLoaded(ctx: AudioContext): Promise<void> {
  if (workletLoadedContexts.has(ctx)) return;
  const inflight = workletLoadingPromises.get(ctx);
  if (inflight) return inflight;
  const promise = (async () => {
    const blob = new Blob([WORKLET_MODULE_SOURCE], { type: 'application/javascript' });
    const url = URL.createObjectURL(blob);
    try {
      await ctx.audioWorklet.addModule(url);
      workletLoadedContexts.add(ctx);
    } finally {
      URL.revokeObjectURL(url);
      workletLoadingPromises.delete(ctx);
    }
  })();
  workletLoadingPromises.set(ctx, promise);
  return promise;
}

function getAudioContextConstructor(): typeof AudioContext | undefined {
  if (typeof window === 'undefined') return undefined;
  return (
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  );
}

const INV_32768 = 1 / 32768;

function pcm24kBase64ToFloat32(base64: string): Float32Array<ArrayBuffer> {
  const normalized = base64.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
  const bin = window.atob(normalized);
  const sampleCount = Math.floor(bin.length / 2);
  const float32 = new Float32Array(new ArrayBuffer(sampleCount * 4));
  for (let i = 0; i < sampleCount; i++) {
    const lo = bin.charCodeAt(i * 2);
    const hi = bin.charCodeAt(i * 2 + 1);
    let sample = (hi << 8) | lo;
    if (sample >= 0x8000) sample -= 0x10000;
    float32[i] = sample * INV_32768;
  }
  return float32;
}

function float32To16kPcmBase64(input: Float32Array, inputSampleRate: number): string {
  const outLen =
    inputSampleRate === INPUT_TARGET_SAMPLE_RATE
      ? input.length
      : Math.max(1, Math.floor(input.length / (inputSampleRate / INPUT_TARGET_SAMPLE_RATE)));
  const buffer = new ArrayBuffer(outLen * 2);
  const view = new DataView(buffer);

  if (inputSampleRate === INPUT_TARGET_SAMPLE_RATE) {
    for (let i = 0; i < outLen; i++) {
      const clamped = Math.max(-1, Math.min(1, input[i]));
      const int16 = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
      view.setInt16(i * 2, int16, true);
    }
  } else {
    const ratio = inputSampleRate / INPUT_TARGET_SAMPLE_RATE;
    for (let i = 0; i < outLen; i++) {
      const srcPos = i * ratio;
      const idx0 = Math.floor(srcPos);
      const idx1 = Math.min(idx0 + 1, input.length - 1);
      const frac = srcPos - idx0;
      const val = input[idx0] * (1 - frac) + input[idx1] * frac;
      const clamped = Math.max(-1, Math.min(1, val));
      const int16 = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
      view.setInt16(i * 2, int16, true);
    }
  }

  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x4000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return window.btoa(binary);
}

function blobToBase64(blob: Blob): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onerror = () => resolve(null);
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const base64 = result.includes(',') ? result.split(',')[1] : result;
      resolve(base64 || null);
    };
    reader.readAsDataURL(blob);
  });
}

export function useLiveTalk({
  getLiveSessionContext,
  onLiveTurnComplete,
  onProcessAudioTurn,
  onSpeakReply,
  onStopAudio,
  onUnlockAudio,
}: UseLiveTalkOptions) {
  const [isActive, setIsActive] = useState(false);
  const [status, setStatus] = useState<LiveTalkStatus>('idle');
  const [error, setError] = useState<string | null>(null);

  const liveTranscriptRef = useRef('');
  const transcriptListenersRef = useRef<Set<() => void>>(new Set());

  const setLiveTranscript = useCallback((nextTranscript: string) => {
    if (liveTranscriptRef.current === nextTranscript) return;
    liveTranscriptRef.current = nextTranscript;
    transcriptListenersRef.current.forEach((listener) => listener());
  }, []);

  const subscribeLiveTranscript = useCallback((listener: () => void) => {
    transcriptListenersRef.current.add(listener);
    return () => {
      transcriptListenersRef.current.delete(listener);
    };
  }, []);

  const getLiveTranscriptSnapshot = useCallback(() => liveTranscriptRef.current, []);

  const isActiveRef = useRef(false);
  const sessionGenRef = useRef(0);
  const streamRef = useRef<MediaStream | null>(null);

  // Cached, single reusable AudioContexts (fixed 24000Hz output; 16000Hz preferred input)
  const outputAudioCtxRef = useRef<AudioContext | null>(null);
  const inputAudioCtxRef = useRef<AudioContext | null>(null);
  const nextPlayTimeRef = useRef(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());

  // Direct WebSocket live streaming refs
  const wsRef = useRef<WebSocket | null>(null);
  const workletNodeRef = useRef<AudioWorkletNode | null>(null);
  const processorNodeRef = useRef<ScriptProcessorNode | null>(null);
  const silentGainRef = useRef<GainNode | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const turnInputRef = useRef('');
  const turnOutputRef = useRef('');
  const turnAudioCompletedRef = useRef(false);

  // Secondary fallback refs (only used if WebSocket fails to connect)
  const analyserRef = useRef<AnalyserNode | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const pollIntervalRef = useRef<number | null>(null);
  const delayTimeoutRef = useRef<number | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const callbacksRef = useRef({
    getLiveSessionContext,
    onLiveTurnComplete,
    onProcessAudioTurn,
    onSpeakReply,
    onStopAudio,
    onUnlockAudio,
  });
  callbacksRef.current = {
    getLiveSessionContext,
    onLiveTurnComplete,
    onProcessAudioTurn,
    onSpeakReply,
    onStopAudio,
    onUnlockAudio,
  };

  const getOrCreateOutputAudioContext = useCallback((): AudioContext | null => {
    const AudioCtx = getAudioContextConstructor();
    if (!AudioCtx) return null;
    if (outputAudioCtxRef.current && outputAudioCtxRef.current.state !== 'closed') {
      if (outputAudioCtxRef.current.state === 'suspended') {
        void outputAudioCtxRef.current.resume().catch(() => {
          // Ignore resume errors
        });
      }
      return outputAudioCtxRef.current;
    }
    let ctx: AudioContext;
    try {
      ctx = new AudioCtx({ sampleRate: OUTPUT_SAMPLE_RATE });
    } catch {
      ctx = new AudioCtx();
    }
    outputAudioCtxRef.current = ctx;
    return ctx;
  }, []);

  const getOrCreateInputAudioContext = useCallback((): AudioContext | null => {
    const AudioCtx = getAudioContextConstructor();
    if (!AudioCtx) return null;
    if (inputAudioCtxRef.current && inputAudioCtxRef.current.state !== 'closed') {
      if (inputAudioCtxRef.current.state === 'suspended') {
        void inputAudioCtxRef.current.resume().catch(() => {
          // Ignore resume errors
        });
      }
      return inputAudioCtxRef.current;
    }
    let ctx: AudioContext;
    try {
      ctx = new AudioCtx({ sampleRate: INPUT_TARGET_SAMPLE_RATE });
    } catch {
      ctx = new AudioCtx();
    }
    inputAudioCtxRef.current = ctx;
    return ctx;
  }, []);

  const stopScheduledAudio = useCallback(() => {
    nextPlayTimeRef.current = 0;
    for (const source of activeSourcesRef.current) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Ignore already stopped source
      }
      try {
        source.disconnect();
      } catch {
        // Ignore disconnect error
      }
    }
    activeSourcesRef.current.clear();
  }, []);

  const schedulePcm24kChunk = useCallback(
    (base64Pcm: string, gen: number) => {
      if (!isActiveRef.current || gen !== sessionGenRef.current) return;
      const ctx = getOrCreateOutputAudioContext();
      if (!ctx || ctx.state === 'closed') return;

      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {
          // Ignore resume errors
        });
      }

      const float32 = pcm24kBase64ToFloat32(base64Pcm);
      if (float32.length === 0) return;

      // Fixed 24000Hz sample rate — no per-chunk header/sample-rate parsing
      const buffer = ctx.createBuffer(1, float32.length, OUTPUT_SAMPLE_RATE);
      buffer.getChannelData(0).set(float32);

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      activeSourcesRef.current.add(source);

      source.onended = () => {
        activeSourcesRef.current.delete(source);
        if (!isActiveRef.current || gen !== sessionGenRef.current) return;
        if (activeSourcesRef.current.size === 0 && turnAudioCompletedRef.current) {
          turnAudioCompletedRef.current = false;
          setStatus('listening');
        }
      };

      // Play first chunk immediately upon arrival (zero pre-buffering delay)
      const now = ctx.currentTime;
      const startAt = nextPlayTimeRef.current > now ? nextPlayTimeRef.current : now;
      source.start(startAt);
      nextPlayTimeRef.current = startAt + buffer.duration;
    },
    [getOrCreateOutputAudioContext]
  );

  const clearTurnTimers = useCallback(() => {
    if (pollIntervalRef.current !== null) {
      window.clearInterval(pollIntervalRef.current);
      pollIntervalRef.current = null;
    }
    if (delayTimeoutRef.current !== null) {
      window.clearTimeout(delayTimeoutRef.current);
      delayTimeoutRef.current = null;
    }
  }, []);

  const stopAllHardware = useCallback(() => {
    clearTurnTimers();
    stopScheduledAudio();

    if (wsRef.current) {
      const ws = wsRef.current;
      wsRef.current = null;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: 'stop' }));
        } catch {
          // Ignore send errors
        }
      }
      try {
        ws.close();
      } catch {
        // Ignore close errors
      }
    }

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }

    const rec = recorderRef.current;
    recorderRef.current = null;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.ondataavailable = null;
        rec.onstop = null;
        rec.onerror = null;
        rec.stop();
      } catch {
        // Ignore recorder stop errors
      }
    }

    if (workletNodeRef.current) {
      workletNodeRef.current.port.onmessage = null;
      try {
        workletNodeRef.current.disconnect();
      } catch {
        // Ignore
      }
      workletNodeRef.current = null;
    }

    if (processorNodeRef.current) {
      processorNodeRef.current.onaudioprocess = null;
      try {
        processorNodeRef.current.disconnect();
      } catch {
        // Ignore
      }
      processorNodeRef.current = null;
    }

    if (silentGainRef.current) {
      try {
        silentGainRef.current.disconnect();
      } catch {
        // Ignore
      }
      silentGainRef.current = null;
    }

    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.disconnect();
      } catch {
        // Ignore
      }
      sourceNodeRef.current = null;
    }

    analyserRef.current = null;

    if (inputAudioCtxRef.current && inputAudioCtxRef.current.state === 'running') {
      void inputAudioCtxRef.current.suspend().catch(() => {
        // Ignore suspend error
      });
    }

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  }, [clearTurnTimers, stopScheduledAudio]);

  const endCall = useCallback(() => {
    sessionGenRef.current += 1;
    isActiveRef.current = false;
    turnInputRef.current = '';
    turnOutputRef.current = '';
    turnAudioCompletedRef.current = false;
    stopAllHardware();
    callbacksRef.current.onStopAudio();
    setIsActive(false);
    setStatus('idle');
    setLiveTranscript('');
  }, [setLiveTranscript, stopAllHardware]);

  useEffect(() => {
    return () => {
      sessionGenRef.current += 1;
      isActiveRef.current = false;
      stopAllHardware();
      if (inputAudioCtxRef.current && inputAudioCtxRef.current.state !== 'closed') {
        void inputAudioCtxRef.current.close().catch(() => {});
        inputAudioCtxRef.current = null;
      }
      if (outputAudioCtxRef.current && outputAudioCtxRef.current.state !== 'closed') {
        void outputAudioCtxRef.current.close().catch(() => {});
        outputAudioCtxRef.current = null;
      }
    };
  }, [stopAllHardware]);

  const setMicTracksEnabled = (enabled: boolean) => {
    if (!streamRef.current) return;
    streamRef.current.getAudioTracks().forEach((track) => {
      track.enabled = enabled;
    });
  };

  // Secondary REST fallback path (only triggered if WebSocket connection is blocked/unavailable)
  const startFallbackListeningTurn = useCallback(
    (gen: number) => {
      if (!isActiveRef.current || gen !== sessionGenRef.current) return;
      const stream = streamRef.current;
      const inputCtx = getOrCreateInputAudioContext();
      if (!stream || !inputCtx) return;

      if (!analyserRef.current) {
        const analyser = inputCtx.createAnalyser();
        analyser.fftSize = 1024;
        analyser.smoothingTimeConstant = 0.25;
        const src = inputCtx.createMediaStreamSource(stream);
        src.connect(analyser);
        sourceNodeRef.current = src;
        analyserRef.current = analyser;
      }

      const analyser = analyserRef.current;
      clearTurnTimers();
      setMicTracksEnabled(true);
      setStatus('listening');
      setLiveTranscript('');

      if (typeof MediaRecorder === 'undefined') {
        setError('Audio recording is not supported in this browser.');
        endCall();
        return;
      }

      const chunks: Blob[] = [];
      const canCheckMime = typeof MediaRecorder.isTypeSupported === 'function';
      const preferredMimeType =
        canCheckMime && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
          ? 'audio/webm;codecs=opus'
          : canCheckMime && MediaRecorder.isTypeSupported('audio/webm')
            ? 'audio/webm'
            : canCheckMime && MediaRecorder.isTypeSupported('audio/mp4')
              ? 'audio/mp4'
              : '';

      let recorder: MediaRecorder;
      try {
        recorder = preferredMimeType
          ? new MediaRecorder(stream, { mimeType: preferredMimeType })
          : new MediaRecorder(stream);
      } catch {
        setError('Unable to initialize microphone recording for Live Talk.');
        endCall();
        return;
      }

      recorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunks.push(event.data);
        }
      };

      const dataArray = new Uint8Array(analyser.fftSize);
      const startedAt = Date.now();
      let speechDetected = false;
      let speechFrames = 0;
      let lastSpeechAt = 0;
      let noiseFloorSum = 0;
      let noiseFloorCount = 0;
      let stopping = false;

      const triggerStop = () => {
        if (stopping) return;
        stopping = true;
        clearTurnTimers();
        if (recorder.state === 'recording') {
          try {
            recorder.stop();
          } catch {
            if (isActiveRef.current && gen === sessionGenRef.current) {
              startFallbackListeningTurn(gen);
            }
          }
        }
      };

      recorder.onerror = () => {
        clearTurnTimers();
        if (isActiveRef.current && gen === sessionGenRef.current) {
          delayTimeoutRef.current = window.setTimeout(() => {
            startFallbackListeningTurn(gen);
          }, 200);
        }
      };

      recorder.onstop = () => {
        clearTurnTimers();
        if (!isActiveRef.current || gen !== sessionGenRef.current) return;

        const chunkMime = chunks.find((c) => Boolean(c.type))?.type || '';
        const rawRecorderMime =
          recorder.mimeType || chunkMime || preferredMimeType || 'audio/webm';
        const blob = new Blob(chunks, { type: rawRecorderMime });
        const mimeType =
          (blob.type || rawRecorderMime).split(';')[0].trim().toLowerCase() || 'audio/webm';

        if (!speechDetected || blob.size < 1200) {
          delayTimeoutRef.current = window.setTimeout(() => {
            startFallbackListeningTurn(gen);
          }, 120);
          return;
        }

        setMicTracksEnabled(false);
        setStatus('thinking');
        setLiveTranscript('Understanding your voice...');

        void (async () => {
          const base64 = await blobToBase64(blob);
          if (!isActiveRef.current || gen !== sessionGenRef.current) return;

          if (!base64) {
            startFallbackListeningTurn(gen);
            return;
          }

          const controller = new AbortController();
          abortControllerRef.current = controller;

          try {
            const result = await callbacksRef.current.onProcessAudioTurn(
              base64,
              mimeType,
              controller.signal
            );

            if (abortControllerRef.current === controller) {
              abortControllerRef.current = null;
            }
            if (controller.signal.aborted || !isActiveRef.current || gen !== sessionGenRef.current) {
              return;
            }

            if (!result || result.isSilence || !result.reply.trim()) {
              startFallbackListeningTurn(gen);
              return;
            }

            setStatus('speaking');
            setLiveTranscript(result.userTranscript || result.reply);

            await callbacksRef.current.onSpeakReply(result.reply, result.detectedLangCode);

            if (!isActiveRef.current || gen !== sessionGenRef.current) {
              return;
            }

            delayTimeoutRef.current = window.setTimeout(() => {
              startFallbackListeningTurn(gen);
            }, 220);
          } catch (err) {
            if (abortControllerRef.current === controller) {
              abortControllerRef.current = null;
            }
            if (controller.signal.aborted || !isActiveRef.current || gen !== sessionGenRef.current) {
              return;
            }
            const msg =
              err instanceof Error && err.message
                ? err.message
                : 'Live Talk hit a connection snag. Please try again.';
            setError(msg);
            endCall();
          }
        })();
      };

      try {
        recorder.start(250);
      } catch {
        setError('Unable to start microphone recording for Live Talk.');
        endCall();
        return;
      }

      pollIntervalRef.current = window.setInterval(() => {
        if (!isActiveRef.current || gen !== sessionGenRef.current || stopping) {
          clearTurnTimers();
          return;
        }

        analyser.getByteTimeDomainData(dataArray);
        let sumSq = 0;
        for (let i = 0; i < dataArray.length; i++) {
          const centered = (dataArray[i] - 128) / 128;
          sumSq += centered * centered;
        }
        const rms = Math.sqrt(sumSq / dataArray.length);
        const now = Date.now();

        if (!speechDetected && now - startedAt < 400) {
          noiseFloorSum += rms;
          noiseFloorCount += 1;
        }
        const avgNoiseFloor = noiseFloorCount > 0 ? noiseFloorSum / noiseFloorCount : 0.008;
        const speechThreshold = Math.min(0.08, Math.max(0.02, avgNoiseFloor * 2.4));

        if (rms >= speechThreshold) {
          speechFrames += 1;
          if (!speechDetected && speechFrames >= 3) {
            speechDetected = true;
          }
          if (speechDetected) {
            lastSpeechAt = now;
          }
        } else if (speechDetected && rms >= speechThreshold * 0.78) {
          lastSpeechAt = now;
        } else if (!speechDetected) {
          speechFrames = Math.max(0, speechFrames - 1);
        }

        if (speechDetected && now - lastSpeechAt >= SILENCE_HANGOVER_MS) {
          triggerStop();
          return;
        }

        if (now - startedAt >= MAX_FALLBACK_TURN_MS) {
          triggerStop();
        }
      }, RMS_POLL_INTERVAL_MS);
    },
    [clearTurnTimers, endCall, getOrCreateInputAudioContext, setLiveTranscript]
  );

  // Primary direct real-time WebSocket streaming session (zero timeout drops, immediate chunk playback)
  const startRealtimeStream = useCallback(
    (stream: MediaStream, gen: number, reconnectAttempt = 0) => {
      if (!isActiveRef.current || gen !== sessionGenRef.current) return;

      const inputCtx = getOrCreateInputAudioContext();
      if (!inputCtx) {
        startFallbackListeningTurn(gen);
        return;
      }

      if (inputCtx.state === 'suspended') {
        void inputCtx.resume().catch(() => {});
      }

      const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${wsProto}//${window.location.host}/api/live-ws`;

      let ws: WebSocket;
      try {
        ws = new WebSocket(wsUrl);
      } catch {
        startFallbackListeningTurn(gen);
        return;
      }

      wsRef.current = ws;
      let streamReady = false;
      let switchedToFallback = false;

      const detachMicGraph = () => {
        if (workletNodeRef.current) {
          workletNodeRef.current.port.onmessage = null;
          try {
            workletNodeRef.current.disconnect();
          } catch {
            // Ignore
          }
          workletNodeRef.current = null;
        }
        if (processorNodeRef.current) {
          processorNodeRef.current.onaudioprocess = null;
          try {
            processorNodeRef.current.disconnect();
          } catch {
            // Ignore
          }
          processorNodeRef.current = null;
        }
        if (silentGainRef.current) {
          try {
            silentGainRef.current.disconnect();
          } catch {
            // Ignore
          }
          silentGainRef.current = null;
        }
        if (sourceNodeRef.current) {
          try {
            sourceNodeRef.current.disconnect();
          } catch {
            // Ignore
          }
          sourceNodeRef.current = null;
        }
      };

      const startLegacyScriptProcessor = () => {
        if (
          !isActiveRef.current ||
          gen !== sessionGenRef.current ||
          wsRef.current !== ws
        ) {
          return;
        }
        const source = inputCtx.createMediaStreamSource(stream);
        const processor = inputCtx.createScriptProcessor(4096, 1, 1);
        const silentGain = inputCtx.createGain();
        silentGain.gain.value = 0;

        const actualSampleRate = inputCtx.sampleRate || INPUT_TARGET_SAMPLE_RATE;

        processor.onaudioprocess = (event) => {
          if (
            !isActiveRef.current ||
            gen !== sessionGenRef.current ||
            ws.readyState !== WebSocket.OPEN ||
            ws.bufferedAmount > 65536
          ) {
            return;
          }
          const channelData = event.inputBuffer.getChannelData(0);
          const base64Pcm = float32To16kPcmBase64(channelData, actualSampleRate);
          try {
            ws.send(JSON.stringify({ type: 'audio', data: base64Pcm }));
          } catch {
            // Ignore send error
          }
        };

        source.connect(processor);
        processor.connect(silentGain);
        silentGain.connect(inputCtx.destination);

        sourceNodeRef.current = source;
        processorNodeRef.current = processor;
        silentGainRef.current = silentGain;
      };

      const startMicStreaming = () => {
        if (!isActiveRef.current || gen !== sessionGenRef.current) return;
        detachMicGraph();

        const canUseWorklet =
          typeof AudioWorkletNode !== 'undefined' && Boolean(inputCtx.audioWorklet);

        if (!canUseWorklet) {
          startLegacyScriptProcessor();
          return;
        }

        void (async () => {
          try {
            await ensureMicWorkletLoaded(inputCtx);
            if (
              !isActiveRef.current ||
              gen !== sessionGenRef.current ||
              wsRef.current !== ws ||
              ws.readyState === WebSocket.CLOSED ||
              ws.readyState === WebSocket.CLOSING
            ) {
              return;
            }
            const source = inputCtx.createMediaStreamSource(stream);
            const workletNode = new AudioWorkletNode(inputCtx, WORKLET_PROCESSOR_NAME, {
              numberOfInputs: 1,
              numberOfOutputs: 1,
              channelCount: 1,
            });
            const silentGain = inputCtx.createGain();
            silentGain.gain.value = 0;
            const actualSampleRate = inputCtx.sampleRate || INPUT_TARGET_SAMPLE_RATE;

            workletNode.port.onmessage = (event: MessageEvent<Float32Array>) => {
              if (
                !isActiveRef.current ||
                gen !== sessionGenRef.current ||
                ws.readyState !== WebSocket.OPEN ||
                ws.bufferedAmount > 65536
              ) {
                return;
              }
              const channelData = event.data;
              if (!channelData || channelData.length === 0) return;
              const base64Pcm = float32To16kPcmBase64(channelData, actualSampleRate);
              try {
                ws.send(JSON.stringify({ type: 'audio', data: base64Pcm }));
              } catch {
                // Ignore send error
              }
            };

            source.connect(workletNode);
            workletNode.connect(silentGain);
            silentGain.connect(inputCtx.destination);

            sourceNodeRef.current = source;
            workletNodeRef.current = workletNode;
            silentGainRef.current = silentGain;
          } catch {
            detachMicGraph();
            startLegacyScriptProcessor();
          }
        })();
      };

      const flushPendingTurn = () => {
        const userText = turnInputRef.current.trim();
        const assistantText = turnOutputRef.current.trim();
        turnInputRef.current = '';
        turnOutputRef.current = '';
        if ((userText || assistantText) && callbacksRef.current.onLiveTurnComplete) {
          callbacksRef.current.onLiveTurnComplete(
            userText || 'Spoken message',
            assistantText || 'Got it!'
          );
        }
      };

      ws.onopen = () => {
        if (!isActiveRef.current || gen !== sessionGenRef.current) {
          try {
            ws.close();
          } catch {
            // Ignore
          }
          return;
        }

        const ctxPayload = callbacksRef.current.getLiveSessionContext?.();
        ws.send(
          JSON.stringify({
            type: 'start',
            ...(ctxPayload || {}),
          })
        );
        startMicStreaming();
      };

      ws.onmessage = (event) => {
        if (!isActiveRef.current || gen !== sessionGenRef.current) return;
        let msg: {
          type?: string;
          data?: string;
          text?: string;
          error?: string;
        };
        try {
          msg = JSON.parse(String(event.data)) as typeof msg;
        } catch {
          return;
        }

        switch (msg.type) {
          case 'ready':
            streamReady = true;
            setStatus('listening');
            break;

          case 'inputTranscript':
            if (msg.text) {
              turnInputRef.current += msg.text;
              if (activeSourcesRef.current.size === 0 && !turnOutputRef.current) {
                setLiveTranscript(turnInputRef.current.trim());
              }
            }
            break;

          case 'outputTranscript':
            if (msg.text) {
              turnOutputRef.current += msg.text;
              setLiveTranscript(turnOutputRef.current.trim());
            }
            break;

          case 'audio':
            if (msg.data) {
              turnAudioCompletedRef.current = false;
              setStatus('speaking');
              schedulePcm24kChunk(msg.data, gen);
            }
            break;

          case 'interrupted':
            stopScheduledAudio();
            turnAudioCompletedRef.current = false;
            flushPendingTurn();
            setStatus('listening');
            break;

          case 'turnComplete':
            turnAudioCompletedRef.current = true;
            flushPendingTurn();
            if (activeSourcesRef.current.size === 0) {
              turnAudioCompletedRef.current = false;
              setStatus('listening');
            }
            break;

          case 'error':
            if (!streamReady && !switchedToFallback) {
              switchedToFallback = true;
              detachMicGraph();
              try {
                ws.close();
              } catch {
                // Ignore
              }
              startFallbackListeningTurn(gen);
            } else if (msg.error) {
              setError(msg.error);
              endCall();
            }
            break;

          case 'closed':
            if (isActiveRef.current && gen === sessionGenRef.current && !switchedToFallback) {
              flushPendingTurn();
              detachMicGraph();
              if (reconnectAttempt < 2) {
                delayTimeoutRef.current = window.setTimeout(() => {
                  startRealtimeStream(stream, gen, reconnectAttempt + 1);
                }, 200);
              } else {
                startFallbackListeningTurn(gen);
              }
            }
            break;
        }
      };

      ws.onerror = () => {
        if (!isActiveRef.current || gen !== sessionGenRef.current || switchedToFallback) return;
        if (!streamReady) {
          switchedToFallback = true;
          detachMicGraph();
          try {
            ws.close();
          } catch {
            // Ignore
          }
          startFallbackListeningTurn(gen);
        }
      };

      ws.onclose = () => {
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        if (!isActiveRef.current || gen !== sessionGenRef.current || switchedToFallback) return;
        detachMicGraph();
        if (!streamReady) {
          switchedToFallback = true;
          startFallbackListeningTurn(gen);
        } else if (reconnectAttempt < 2) {
          delayTimeoutRef.current = window.setTimeout(() => {
            startRealtimeStream(stream, gen, reconnectAttempt + 1);
          }, 200);
        } else {
          startFallbackListeningTurn(gen);
        }
      };
    },
    [
      endCall,
      getOrCreateInputAudioContext,
      schedulePcm24kChunk,
      setLiveTranscript,
      startFallbackListeningTurn,
      stopScheduledAudio,
    ]
  );

  const startCall = useCallback(async () => {
    if (isActiveRef.current) {
      endCall();
      return;
    }

    setError(null);
    callbacksRef.current.onUnlockAudio();
    callbacksRef.current.onStopAudio();

    // Synchronously initialize & unlock both reusable AudioContexts inside the user tap gesture (critical for iOS Safari / mobile Chrome)
    const outCtx = getOrCreateOutputAudioContext();
    if (outCtx) {
      try {
        if (outCtx.state === 'suspended') {
          void outCtx.resume().catch(() => {});
        }
        const silentBuf = outCtx.createBuffer(1, 1, OUTPUT_SAMPLE_RATE);
        const silentSrc = outCtx.createBufferSource();
        silentSrc.buffer = silentBuf;
        silentSrc.connect(outCtx.destination);
        silentSrc.onended = () => {
          try {
            silentSrc.disconnect();
          } catch {
            // Ignore disconnect error
          }
        };
        silentSrc.start(0);
      } catch {
        // Ignore silent unlock error
      }
    }
    const inCtx = getOrCreateInputAudioContext();
    if (inCtx && inCtx.state === 'suspended') {
      void inCtx.resume().catch(() => {});
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setError('Microphone capture is not supported in this browser.');
      return;
    }

    const gen = ++sessionGenRef.current;

    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      }

      if (gen !== sessionGenRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      streamRef.current = stream;
      turnInputRef.current = '';
      turnOutputRef.current = '';
      turnAudioCompletedRef.current = false;
      nextPlayTimeRef.current = 0;

      isActiveRef.current = true;
      setIsActive(true);
      setStatus('listening');
      setLiveTranscript('');

      startRealtimeStream(stream, gen, 0);
    } catch {
      stopAllHardware();
      setIsActive(false);
      setStatus('idle');
      setError('Microphone permission is required for Live Talk.');
    }
  }, [
    endCall,
    getOrCreateInputAudioContext,
    getOrCreateOutputAudioContext,
    setLiveTranscript,
    startRealtimeStream,
    stopAllHardware,
  ]);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  return {
    isActive,
    status,
    error,
    subscribeLiveTranscript,
    getLiveTranscriptSnapshot,
    startCall,
    endCall,
    clearError,
  };
}
