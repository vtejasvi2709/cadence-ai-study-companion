import { useCallback, useEffect, useRef, useState } from 'react';

export type LiveTalkStatus = 'idle' | 'listening' | 'thinking' | 'speaking';

export interface LiveTurnResult {
  isSilence: boolean;
  userTranscript: string;
  reply: string;
  detectedLangCode?: string;
}

interface UseLiveTalkOptions {
  onProcessAudioTurn: (
    audioBase64: string,
    mimeType: string,
    signal: AbortSignal
  ) => Promise<LiveTurnResult | null>;
  onSpeakReply: (replyText: string, detectedLangCode?: string) => Promise<void>;
  onStopAudio: () => void;
  onUnlockAudio: () => void;
}

const SILENCE_HANGOVER_MS = 1500;
const MAX_TURN_MS = 45000;
const RMS_POLL_INTERVAL_MS = 60;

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
  onProcessAudioTurn,
  onSpeakReply,
  onStopAudio,
  onUnlockAudio,
}: UseLiveTalkOptions) {
  const [isActive, setIsActive] = useState(false);
  const [status, setStatus] = useState<LiveTalkStatus>('idle');
  const [liveTranscript, setLiveTranscript] = useState('');
  const [error, setError] = useState<string | null>(null);

  const isActiveRef = useRef(false);
  const sessionGenRef = useRef(0);
  const streamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const pollIntervalRef = useRef<number | null>(null);
  const delayTimeoutRef = useRef<number | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const callbacksRef = useRef({
    onProcessAudioTurn,
    onSpeakReply,
    onStopAudio,
    onUnlockAudio,
  });
  callbacksRef.current = {
    onProcessAudioTurn,
    onSpeakReply,
    onStopAudio,
    onUnlockAudio,
  };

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

    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.disconnect();
      } catch {
        // Ignore
      }
      sourceNodeRef.current = null;
    }
    analyserRef.current = null;

    if (audioContextRef.current) {
      try {
        void audioContextRef.current.close();
      } catch {
        // Ignore close errors
      }
      audioContextRef.current = null;
    }

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  }, [clearTurnTimers]);

  const endCall = useCallback(() => {
    sessionGenRef.current += 1;
    isActiveRef.current = false;
    stopAllHardware();
    callbacksRef.current.onStopAudio();
    setIsActive(false);
    setStatus('idle');
    setLiveTranscript('');
  }, [stopAllHardware]);

  useEffect(() => {
    return () => {
      sessionGenRef.current += 1;
      isActiveRef.current = false;
      stopAllHardware();
    };
  }, [stopAllHardware]);

  const setMicTracksEnabled = (enabled: boolean) => {
    if (!streamRef.current) return;
    streamRef.current.getAudioTracks().forEach((track) => {
      track.enabled = enabled;
    });
  };

  const startListeningTurn = useCallback(
    (gen: number) => {
      if (!isActiveRef.current || gen !== sessionGenRef.current) return;
      const stream = streamRef.current;
      const analyser = analyserRef.current;
      if (!stream || !analyser) return;

      clearTurnTimers();
      setMicTracksEnabled(true);
      setStatus('listening');
      setLiveTranscript('');

      if (audioContextRef.current && audioContextRef.current.state === 'suspended') {
        void audioContextRef.current.resume().catch(() => {
          // Ignore resume errors on background tabs
        });
      }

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
            recorder.requestData();
          } catch {
            // Ignore requestData error
          }
          try {
            recorder.stop();
          } catch {
            if (isActiveRef.current && gen === sessionGenRef.current) {
              startListeningTurn(gen);
            }
          }
        }
      };

      recorder.onerror = () => {
        clearTurnTimers();
        if (isActiveRef.current && gen === sessionGenRef.current) {
          delayTimeoutRef.current = window.setTimeout(() => {
            startListeningTurn(gen);
          }, 250);
        }
      };

      recorder.onstop = () => {
        clearTurnTimers();
        if (!isActiveRef.current || gen !== sessionGenRef.current) return;

        const mimeType = (recorder.mimeType || 'audio/webm').split(';')[0];
        const blob = new Blob(chunks, { type: mimeType });

        if (!speechDetected || blob.size < 1200) {
          delayTimeoutRef.current = window.setTimeout(() => {
            startListeningTurn(gen);
          }, 150);
          return;
        }

        // Mute mic tracks while thinking & speaking so Cadence never hears her own speaker output
        setMicTracksEnabled(false);
        setStatus('thinking');
        setLiveTranscript('Understanding your voice...');

        void (async () => {
          const base64 = await blobToBase64(blob);
          if (!isActiveRef.current || gen !== sessionGenRef.current) return;

          if (!base64) {
            startListeningTurn(gen);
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
              startListeningTurn(gen);
              return;
            }

            setStatus('speaking');
            setLiveTranscript(result.userTranscript || result.reply);

            await callbacksRef.current.onSpeakReply(result.reply, result.detectedLangCode);

            if (!isActiveRef.current || gen !== sessionGenRef.current) {
              return;
            }

            // Small echo-decay buffer after speaker audio finishes before opening next listening turn
            delayTimeoutRef.current = window.setTimeout(() => {
              startListeningTurn(gen);
            }, 260);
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

        if (now - startedAt >= MAX_TURN_MS) {
          triggerStop();
        }
      }, RMS_POLL_INTERVAL_MS);
    },
    [clearTurnTimers, endCall]
  );

  const startCall = useCallback(async () => {
    if (isActiveRef.current) {
      endCall();
      return;
    }

    setError(null);
    callbacksRef.current.onUnlockAudio();
    callbacksRef.current.onStopAudio();

    if (
      !navigator.mediaDevices ||
      !navigator.mediaDevices.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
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

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) {
        stream.getTracks().forEach((t) => t.stop());
        setError('Web Audio is not supported in this browser.');
        return;
      }
      const audioCtx = new AudioCtx();
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume();
      }

      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.25;

      const sourceNode = audioCtx.createMediaStreamSource(stream);
      sourceNode.connect(analyser);

      streamRef.current = stream;
      audioContextRef.current = audioCtx;
      analyserRef.current = analyser;
      sourceNodeRef.current = sourceNode;

      isActiveRef.current = true;
      setIsActive(true);
      startListeningTurn(gen);
    } catch {
      stopAllHardware();
      setIsActive(false);
      setStatus('idle');
      setError('Microphone permission is required for Live Talk.');
    }
  }, [endCall, startListeningTurn, stopAllHardware]);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  return {
    isActive,
    status,
    liveTranscript,
    error,
    startCall,
    endCall,
    clearError,
  };
}
