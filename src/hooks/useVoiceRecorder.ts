import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { AttachmentItem } from '../types/study';

export interface VoiceRecorderSnapshot {
  recordingSeconds: number;
  liveTranscript: string;
}

export function useVoiceRecorderStatus(
  subscribe: (listener: () => void) => () => void,
  getSnapshot: () => VoiceRecorderSnapshot
): VoiceRecorderSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useVoiceRecorder() {
  const [isRecording, setIsRecording] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const snapshotRef = useRef<VoiceRecorderSnapshot>({
    recordingSeconds: 0,
    liveTranscript: '',
  });
  const listenersRef = useRef<Set<() => void>>(new Set());

  const emitSnapshot = useCallback((nextSeconds: number, nextTranscript: string) => {
    const prev = snapshotRef.current;
    if (prev.recordingSeconds === nextSeconds && prev.liveTranscript === nextTranscript) {
      return;
    }
    snapshotRef.current = {
      recordingSeconds: nextSeconds,
      liveTranscript: nextTranscript,
    };
    listenersRef.current.forEach((listener) => listener());
  }, []);

  const subscribeRecorderStatus = useCallback((listener: () => void) => {
    listenersRef.current.add(listener);
    return () => {
      listenersRef.current.delete(listener);
    };
  }, []);

  const getRecorderStatusSnapshot = useCallback(() => snapshotRef.current, []);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const recognitionRef = useRef<any>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const transcriptRef = useRef<string>('');
  const selectedMimeTypeRef = useRef<string>('');

  const cleanup = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (recognitionRef.current) {
      try {
        recognitionRef.current.onresult = null;
        recognitionRef.current.onerror = null;
        recognitionRef.current.onend = null;
        recognitionRef.current.abort();
      } catch {
        // Ignore abort errors
      }
      recognitionRef.current = null;
    }
    mediaRecorderRef.current = null;
    selectedMimeTypeRef.current = '';
  }, []);

  useEffect(() => {
    return cleanup;
  }, [cleanup]);

  const startRecording = useCallback(async () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      return;
    }
    setError(null);
    transcriptRef.current = '';
    emitSnapshot(0, '');

    if (
      !navigator.mediaDevices ||
      !navigator.mediaDevices.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      setError('Microphone recording is not supported in this browser.');
      return;
    }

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
      streamRef.current = stream;
      chunksRef.current = [];

      // Optional live caption preview on desktop browsers only; on mobile phones
      // running SpeechRecognition alongside MediaRecorder steals microphone focus
      // and can cause MediaRecorder to capture silent frames.
      const isMobileDevice =
        typeof navigator !== 'undefined' &&
        /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const SpeechRecognitionClass =
        !isMobileDevice && typeof window !== 'undefined'
          ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
          : null;

      if (SpeechRecognitionClass) {
        try {
          const recognition = new SpeechRecognitionClass();
          recognition.continuous = true;
          recognition.interimResults = true;
          recognition.lang = 'en-IN';

          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          recognition.onresult = (event: any) => {
            let finalStr = '';
            let interimStr = '';
            for (let i = 0; i < event.results.length; i++) {
              const res = event.results[i];
              if (res.isFinal) {
                finalStr += res[0].transcript;
              } else {
                interimStr += res[0].transcript;
              }
            }
            const full = (finalStr + (interimStr ? ' ' + interimStr : '')).trim();
            if (full) {
              transcriptRef.current = full;
              emitSnapshot(snapshotRef.current.recordingSeconds, full);
            }
          };

          recognition.onerror = () => {
            try {
              recognition.onresult = null;
              recognition.onend = null;
              recognition.abort();
            } catch {
              // Ignore abort failures
            }
            if (recognitionRef.current === recognition) {
              recognitionRef.current = null;
            }
          };

          recognition.start();
          recognitionRef.current = recognition;
        } catch {
          // Live caption preview unavailable; MediaRecorder still captures full audio
        }
      }

      const canCheckMime = typeof MediaRecorder.isTypeSupported === 'function';
      const selectedMimeType =
        canCheckMime && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
          ? 'audio/webm;codecs=opus'
          : canCheckMime && MediaRecorder.isTypeSupported('audio/webm')
            ? 'audio/webm'
            : canCheckMime && MediaRecorder.isTypeSupported('audio/mp4')
              ? 'audio/mp4'
              : canCheckMime && MediaRecorder.isTypeSupported('audio/ogg;codecs=opus')
                ? 'audio/ogg;codecs=opus'
                : canCheckMime && MediaRecorder.isTypeSupported('audio/ogg')
                  ? 'audio/ogg'
                  : '';

      selectedMimeTypeRef.current = selectedMimeType;

      const recorder = selectedMimeType
        ? new MediaRecorder(stream, { mimeType: selectedMimeType })
        : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      // Start without timeslice so the browser writes a single intact audio container
      // and flushes all ondataavailable chunks before onstop fires.
      recorder.start();
      setIsRecording(true);
      emitSnapshot(0, transcriptRef.current);

      timerRef.current = window.setInterval(() => {
        emitSnapshot(snapshotRef.current.recordingSeconds + 1, transcriptRef.current);
      }, 1000);
    } catch {
      cleanup();
      setError('Microphone access was denied. Please allow microphone permissions to record.');
    }
  }, [cleanup, emitSnapshot]);

  const stopRecording = useCallback((): Promise<AttachmentItem | null> => {
    return new Promise((resolve) => {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // Ignore stop errors
        }
      }

      const recorder = mediaRecorderRef.current;
      if (!recorder || recorder.state === 'inactive') {
        setIsRecording(false);
        cleanup();
        resolve(null);
        return;
      }

      let finished = false;
      const finish = (item: AttachmentItem | null) => {
        if (finished) return;
        finished = true;
        window.clearTimeout(safetyTimer);
        chunksRef.current = [];
        cleanup();
        setIsRecording(false);
        emitSnapshot(0, '');
        resolve(item);
      };

      const safetyTimer = window.setTimeout(() => {
        finish(null);
      }, 8000);

      recorder.onerror = () => {
        finish(null);
      };

      recorder.onstop = () => {
        const chunkMime = chunksRef.current.find((chunk) => Boolean(chunk.type))?.type || '';
        const rawRecorderMime =
          recorder.mimeType || chunkMime || selectedMimeTypeRef.current || 'audio/webm';
        const blob = new Blob(chunksRef.current, { type: rawRecorderMime });
        if (blob.size === 0) {
          setError('No audio was captured. Please hold and speak for a moment before sending.');
          finish(null);
          return;
        }

        const cleanMimeType =
          (blob.type || rawRecorderMime).split(';')[0].trim().toLowerCase() || 'audio/webm';
        const ext = cleanMimeType.includes('mp4')
          ? 'm4a'
          : cleanMimeType.includes('ogg')
            ? 'ogg'
            : cleanMimeType.includes('wav')
              ? 'wav'
              : 'webm';
        const fileName = `voice-question-${new Date().toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        }).replace(/[^0-9]/g, '')}.${ext}`;

        const capturedTranscript = transcriptRef.current.trim();

        const reader = new FileReader();
        reader.onerror = () => finish(null);
        reader.onloadend = () => {
          const result = typeof reader.result === 'string' ? reader.result : '';
          const commaIdx = result.indexOf(',');
          const base64Data = commaIdx >= 0 ? result.slice(commaIdx + 1) : result;
          if (!base64Data) {
            finish(null);
            return;
          }
          const previewUrl = URL.createObjectURL(blob);
          finish({
            id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            name: fileName,
            mimeType: cleanMimeType,
            size: blob.size,
            kind: 'audio',
            base64Data,
            previewUrl,
            transcript: capturedTranscript || undefined,
          });
        };
        reader.readAsDataURL(blob);
      };

      try {
        recorder.stop();
      } catch {
        finish(null);
      }
    });
  }, [cleanup, emitSnapshot]);

  const cancelRecording = useCallback(() => {
    const recorder = mediaRecorderRef.current;
    chunksRef.current = [];
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.ondataavailable = null;
        recorder.onerror = null;
        recorder.onstop = null;
        recorder.stop();
      } catch {
        // Ignore recorder stop errors
      }
    }
    if (recognitionRef.current) {
      try {
        recognitionRef.current.onresult = null;
        recognitionRef.current.onerror = null;
        recognitionRef.current.onend = null;
        recognitionRef.current.abort();
      } catch {
        // Ignore
      }
      recognitionRef.current = null;
    }
    transcriptRef.current = '';
    cleanup();
    setIsRecording(false);
    emitSnapshot(0, '');
  }, [cleanup, emitSnapshot]);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  return {
    isRecording,
    error,
    subscribeRecorderStatus,
    getRecorderStatusSnapshot,
    startRecording,
    stopRecording,
    cancelRecording,
    clearError,
  };
}
