import { useCallback, useEffect, useRef, useState } from 'react';
import type { AttachmentItem } from '../types/study';

export function useVoiceRecorder() {
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [liveTranscript, setLiveTranscript] = useState('');
  const [error, setError] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const recognitionRef = useRef<any>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const transcriptRef = useRef<string>('');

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
  }, []);

  useEffect(() => {
    return cleanup;
  }, [cleanup]);

  const startRecording = useCallback(async () => {
    setError(null);
    setLiveTranscript('');
    transcriptRef.current = '';

    if (
      !navigator.mediaDevices ||
      !navigator.mediaDevices.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      setError('Microphone recording is not supported in this browser.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];

      // Optional live caption preview in English; MediaRecorder captures all spoken languages
      // (English, Telugu, Tamil, Hindi, Kannada, Malayalam) directly for Gemini without failing.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const SpeechRecognitionClass =
        (typeof window !== 'undefined' &&
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          ((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition)) ||
        null;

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
              setLiveTranscript(full);
            }
          };

          // Gracefully swallow all browser SpeechRecognition errors (no-speech,
          // language-not-supported, aborted, network, service-not-allowed) so
          // MediaRecorder keeps recording mixed Telugu/Tamil/English with zero error popups.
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
      const mimeType =
        canCheckMime && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
          ? 'audio/webm;codecs=opus'
          : canCheckMime && MediaRecorder.isTypeSupported('audio/webm')
            ? 'audio/webm'
            : canCheckMime && MediaRecorder.isTypeSupported('audio/mp4')
              ? 'audio/mp4'
              : '';

      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.start(250);
      setIsRecording(true);
      setRecordingSeconds(0);

      timerRef.current = window.setInterval(() => {
        setRecordingSeconds((s) => s + 1);
      }, 1000);
    } catch {
      cleanup();
      setError('Microphone access was denied. Please allow microphone permissions to record.');
    }
  }, [cleanup]);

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
        cleanup();
        setIsRecording(false);
        setRecordingSeconds(0);
        resolve(item);
      };

      const safetyTimer = window.setTimeout(() => {
        finish(null);
      }, 4000);

      recorder.onerror = () => {
        finish(null);
      };

      recorder.onstop = () => {
        const mimeType = (recorder.mimeType || 'audio/webm').split(';')[0];
        const blob = new Blob(chunksRef.current, { type: mimeType });
        if (blob.size === 0) {
          finish(null);
          return;
        }
        const ext = mimeType.includes('mp4') ? 'm4a' : 'webm';
        const fileName = `voice-question-${new Date().toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        }).replace(/[^0-9]/g, '')}.${ext}`;

        const capturedTranscript = transcriptRef.current.trim();

        const reader = new FileReader();
        reader.onerror = () => finish(null);
        reader.onloadend = () => {
          const result = typeof reader.result === 'string' ? reader.result : '';
          const base64Data = result.includes(',') ? result.split(',')[1] : result;
          if (!base64Data) {
            finish(null);
            return;
          }
          const previewUrl = URL.createObjectURL(blob);
          finish({
            id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            name: fileName,
            mimeType,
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
        if (recorder.state === 'recording') {
          recorder.requestData();
        }
      } catch {
        // Ignore requestData errors on browsers that disallow it before stop
      }
      try {
        recorder.stop();
      } catch {
        finish(null);
      }
    });
  }, [cleanup]);

  const cancelRecording = useCallback(() => {
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.onstop = null;
      recorder.stop();
    }
    if (recognitionRef.current) {
      try {
        recognitionRef.current.abort();
      } catch {
        // Ignore
      }
      recognitionRef.current = null;
    }
    setLiveTranscript('');
    transcriptRef.current = '';
    cleanup();
    setIsRecording(false);
    setRecordingSeconds(0);
  }, [cleanup]);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  return {
    isRecording,
    recordingSeconds,
    liveTranscript,
    error,
    startRecording,
    stopRecording,
    cancelRecording,
    clearError,
  };
}
