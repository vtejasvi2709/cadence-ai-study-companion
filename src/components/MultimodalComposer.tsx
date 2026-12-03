import { memo, useEffect, useRef, useState } from 'react';
import {
  FileText,
  Headphones,
  ListChecks,
  Loader2,
  Mic,
  Music,
  Paperclip,
  PenTool,
  PhoneOff,
  Presentation,
  Send,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import type { AttachmentItem } from '../types/study';
import { useLiveTalkTranscript, type LiveTalkStatus } from '../hooks/useLiveTalk';
import {
  useVoiceRecorderStatus,
  type VoiceRecorderSnapshot,
} from '../hooks/useVoiceRecorder';
import {
  classifyStudyFile,
  extractDocumentText,
  getFileBadgeLabel,
} from '../lib/documentExtractor';

interface MultimodalComposerProps {
  isSending: boolean;
  isRecording: boolean;
  subscribeRecorderStatus: (listener: () => void) => () => void;
  getRecorderStatusSnapshot: () => VoiceRecorderSnapshot;
  recorderError: string | null;
  isLiveTalkActive: boolean;
  liveTalkStatus: LiveTalkStatus;
  subscribeLiveTranscript: (listener: () => void) => () => void;
  getLiveTranscriptSnapshot: () => string;
  liveTalkError: string | null;
  hasStudyContext?: boolean;
  isSketchpadOpen?: boolean;
  onUserActivity?: () => void;
  onStartRecording: () => void;
  onStopAndAttachRecording: () => Promise<AttachmentItem | null>;
  onCancelRecording: () => void;
  onClearRecorderError: () => void;
  onStartLiveTalk: () => void;
  onEndLiveTalk: () => void;
  onClearLiveTalkError: () => void;
  onToggleSketchpad: () => void;
  onTriggerQuiz: (promptText: string, attachments: AttachmentItem[]) => Promise<void>;
  onSend: (text: string, attachments: AttachmentItem[]) => Promise<void>;
}

const MAX_FILE_SIZE_BYTES = 18 * 1024 * 1024; // 18MB limit for smooth upload

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatRecordingClock(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      const base64 = commaIdx >= 0 ? result.slice(commaIdx + 1) : result;
      resolve(base64);
    };
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

const LiveTalkStatusBar = memo(function LiveTalkStatusBar({
  liveTalkStatus,
  subscribeLiveTranscript,
  getLiveTranscriptSnapshot,
  onEndLiveTalk,
}: {
  liveTalkStatus: LiveTalkStatus;
  subscribeLiveTranscript: (listener: () => void) => () => void;
  getLiveTranscriptSnapshot: () => string;
  onEndLiveTalk: () => void;
}) {
  const liveTalkTranscript = useLiveTalkTranscript(
    subscribeLiveTranscript,
    getLiveTranscriptSnapshot
  );

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center justify-between gap-2.5 sm:gap-3 px-3 sm:px-4 py-2.5 bg-sky-50/90 dark:bg-slate-800 border border-sky-200 dark:border-sky-700/70 rounded-xl"
    >
      <div className="flex items-center gap-2.5 min-w-0 flex-1">
        <div className="inline-flex items-center gap-1.5 shrink-0">
          {liveTalkStatus === 'listening' ? (
            <span className="inline-block w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
          ) : liveTalkStatus === 'thinking' ? (
            <Loader2 className="w-3.5 h-3.5 text-sky-700 dark:text-sky-400 animate-spin" />
          ) : (
            <Volume2 className="w-3.5 h-3.5 text-sky-700 dark:text-sky-400 animate-pulse" />
          )}
          <span className="text-xs font-semibold text-slate-800 dark:text-slate-100 whitespace-nowrap">
            {liveTalkStatus === 'listening'
              ? 'Listening'
              : liveTalkStatus === 'thinking'
                ? 'Thinking...'
                : 'Cadence Speaking'}
          </span>
        </div>

        <span className="text-xs text-slate-600 dark:text-slate-300 truncate min-w-0">
          {liveTalkTranscript
            ? `"${liveTalkTranscript}"`
            : 'Speak in any language — pauses auto-send'}
        </span>
      </div>

      <button
        type="button"
        onClick={onEndLiveTalk}
        aria-label="End Call"
        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-rose-600 rounded-lg hover:bg-rose-700 transition-colors shrink-0 cursor-pointer"
      >
        <PhoneOff className="w-3.5 h-3.5" />
        <span>End Call</span>
      </button>
    </div>
  );
});

const RecordingStatusBar = memo(function RecordingStatusBar({
  subscribeRecorderStatus,
  getRecorderStatusSnapshot,
  onCancelRecording,
  onSendVoice,
}: {
  subscribeRecorderStatus: (listener: () => void) => () => void;
  getRecorderStatusSnapshot: () => VoiceRecorderSnapshot;
  onCancelRecording: () => void;
  onSendVoice: () => void;
}) {
  const { recordingSeconds, liveTranscript } = useVoiceRecorderStatus(
    subscribeRecorderStatus,
    getRecorderStatusSnapshot
  );

  return (
    <div className="flex items-center justify-between gap-2 sm:gap-3 px-3 sm:px-4 py-2.5 bg-rose-50 dark:bg-rose-950/70 border border-rose-200 dark:border-rose-800 rounded-xl">
      <div className="flex items-center gap-2 sm:gap-3 min-w-0">
        <span className="text-xs font-semibold text-rose-700 dark:text-rose-300 shrink-0">
          Recording Voice
        </span>
        <span className="font-mono text-sm font-semibold text-rose-900 dark:text-rose-100 tabular-nums shrink-0">
          {formatRecordingClock(recordingSeconds)}
        </span>
        {liveTranscript ? (
          <span className="text-xs text-slate-700 dark:text-slate-200 truncate italic">
            &ldquo;{liveTranscript}&rdquo;
          </span>
        ) : (
          <span className="text-xs text-slate-400 dark:text-slate-400 hidden sm:inline truncate">
            (Listening — English, Telugu, Tamil, Hindi...)
          </span>
        )}
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={onCancelRecording}
          className="px-2.5 sm:px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onSendVoice}
          className="inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-1.5 text-xs font-medium text-white bg-rose-600 rounded-lg hover:bg-rose-700 cursor-pointer"
        >
          <Square className="w-3 h-3 fill-current" />
          <span>Send Voice</span>
        </button>
      </div>
    </div>
  );
});

export const MultimodalComposer = memo(function MultimodalComposer({
  isSending,
  isRecording,
  subscribeRecorderStatus,
  getRecorderStatusSnapshot,
  recorderError,
  isLiveTalkActive,
  liveTalkStatus,
  subscribeLiveTranscript,
  getLiveTranscriptSnapshot,
  liveTalkError,
  hasStudyContext = false,
  isSketchpadOpen = false,
  onUserActivity,
  onStartRecording,
  onStopAndAttachRecording,
  onCancelRecording,
  onClearRecorderError,
  onStartLiveTalk,
  onEndLiveTalk,
  onClearLiveTalkError,
  onToggleSketchpad,
  onTriggerQuiz,
  onSend,
}: MultimodalComposerProps) {
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<AttachmentItem[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [isExtracting, setIsExtracting] = useState(false);
  const [quizTopicOpen, setQuizTopicOpen] = useState(false);
  const [quizTopicInput, setQuizTopicInput] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const stoppingVoiceRef = useRef(false);
  const attachmentsRef = useRef<AttachmentItem[]>(attachments);
  attachmentsRef.current = attachments;

  useEffect(() => {
    return () => {
      for (const att of attachmentsRef.current) {
        if (att.previewUrl && att.previewUrl.startsWith('blob:')) {
          URL.revokeObjectURL(att.previewUrl);
        }
      }
    };
  }, []);

  const handleFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    onUserActivity?.();
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    setFileError(null);
    if (files.length === 0) return;

    setIsExtracting(true);
    try {
      const added: AttachmentItem[] = [];
      for (const file of files) {
        if (attachments.length + added.length >= 6) {
          setFileError('You can attach up to 6 files per message.');
          break;
        }
        if (file.size > MAX_FILE_SIZE_BYTES) {
          setFileError(`${file.name} exceeds the 18 MB attachment limit.`);
          continue;
        }

        const classified = classifyStudyFile(file);
        if (!classified) {
          setFileError(
            `${file.name} is not a supported image, PDF, Word (.doc/.docx), PowerPoint (.ppt/.pptx), text (.txt/.md), or audio file.`
          );
          continue;
        }

        const { kind, mimeType } = classified;

        try {
          if (kind === 'docx' || kind === 'pptx' || kind === 'text') {
            const extractedText = await extractDocumentText(file, kind);
            added.push({
              id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              name: file.name,
              mimeType,
              size: file.size,
              kind,
              base64Data: '',
              extractedText,
            });
          } else {
            const base64Data = await readFileAsBase64(file);
            const previewUrl =
              kind === 'image' || kind === 'audio' ? URL.createObjectURL(file) : undefined;

            added.push({
              id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              name: file.name,
              mimeType,
              size: file.size,
              kind,
              base64Data,
              previewUrl,
            });
          }
        } catch (err) {
          setFileError(
            err instanceof Error && err.message ? err.message : `Unable to read ${file.name}.`
          );
        }
      }

      if (added.length > 0) {
        setAttachments((prev) => [...prev, ...added]);
      }
    } finally {
      setIsExtracting(false);
    }
  };

  const removeAttachment = (id: string) => {
    setAttachments((prev) => {
      const target = prev.find((a) => a.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((a) => a.id !== id);
    });
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (isSending || isExtracting) return;
    const trimmed = text.trim();
    if (!trimmed && attachments.length === 0) return;

    const currentAttachments = [...attachments];
    setText('');
    setAttachments([]);
    setQuizTopicOpen(false);
    setFileError(null);
    await onSend(trimmed, currentAttachments);
  };

  const handleQuizMeClick = async () => {
    if (isSending || isExtracting) return;
    onUserActivity?.();

    const trimmed = text.trim();
    const currentAttachments = [...attachments];

    if (trimmed || currentAttachments.length > 0 || hasStudyContext) {
      const prompt = trimmed
        ? /\bquiz\b/i.test(trimmed)
          ? trimmed
          : `Quiz me with 5 multiple-choice questions on: ${trimmed}`
        : currentAttachments.length > 0
          ? 'Quiz me with 5 multiple-choice questions based on these attached study notes.'
          : 'Quiz me with 5 multiple-choice questions based on what we have been studying.';
      setText('');
      setAttachments([]);
      setQuizTopicOpen(false);
      setFileError(null);
      await onTriggerQuiz(prompt, currentAttachments);
      return;
    }

    setQuizTopicOpen((open) => !open);
  };

  const handleSubmitQuizTopic = async (topicOverride?: string) => {
    if (isSending || isExtracting) return;
    const chosen = (topicOverride ?? quizTopicInput).trim();
    if (!chosen) return;
    setQuizTopicInput('');
    setQuizTopicOpen(false);
    setFileError(null);
    await onTriggerQuiz(`Quiz me with 5 multiple-choice questions on ${chosen}.`, []);
  };

  const handleStopAndSendVoice = async () => {
    if (stoppingVoiceRef.current || isSending) return;
    stoppingVoiceRef.current = true;
    try {
      const audioAtt = await onStopAndAttachRecording();
      if (!audioAtt) return;
      const currentAttachments = [...attachments, audioAtt];
      const currentText = text.trim();

      setText('');
      setAttachments([]);
      setFileError(null);
      await onSend(currentText, currentAttachments);
    } finally {
      stoppingVoiceRef.current = false;
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  return (
    <div className="shrink-0 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 px-3 sm:px-6 lg:px-10 py-2.5 sm:py-3.5 pb-[max(0.625rem,env(safe-area-inset-bottom))]">
      <div className="max-w-3xl mx-auto space-y-2.5 min-w-0">
        {(fileError || recorderError || liveTalkError) && (
          <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs text-rose-800 dark:text-rose-200 bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 rounded-lg">
            <span>{fileError || recorderError || liveTalkError}</span>
            <button
              type="button"
              onClick={() => {
                setFileError(null);
                onClearRecorderError();
                onClearLiveTalkError();
              }}
              aria-label="Dismiss error"
              className="text-rose-700 hover:text-rose-900 dark:text-rose-300 dark:hover:text-rose-100 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Quick Topic Prompt for Quiz Me when starting a fresh empty chat */}
        {quizTopicOpen && !isLiveTalkActive && !isRecording && (
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 px-3 py-2 bg-sky-50/70 dark:bg-slate-800 border border-sky-200 dark:border-sky-800 rounded-xl">
            <input
              type="text"
              value={quizTopicInput}
              onChange={(e) => setQuizTopicInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleSubmitQuizTopic();
                } else if (e.key === 'Escape') {
                  setQuizTopicOpen(false);
                }
              }}
              placeholder="Enter any topic to quiz yourself on (e.g. Recursion, Cell Division)..."
              autoFocus
              className="flex-1 min-w-0 px-2.5 py-1.5 text-xs sm:text-sm bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:border-sky-600"
            />
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={!quizTopicInput.trim() || isSending}
                onClick={() => void handleSubmitQuizTopic()}
                className="px-3 py-1.5 text-xs font-medium text-white bg-sky-600 hover:bg-sky-700 disabled:opacity-40 rounded-lg cursor-pointer whitespace-nowrap"
              >
                Start 5-Q Quiz
              </button>
              <button
                type="button"
                onClick={() => setQuizTopicOpen(false)}
                aria-label="Cancel quiz prompt"
                className="inline-flex items-center justify-center w-7 h-7 rounded-lg text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Attachment Preview Strip */}
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {attachments.map((att) => (
              <div
                key={att.id}
                className="relative flex items-center gap-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg p-1.5 pr-7 max-w-[240px]"
              >
                {att.kind === 'image' && att.previewUrl ? (
                  <img
                    src={att.previewUrl}
                    alt={att.name}
                    decoding="async"
                    referrerPolicy="no-referrer"
                    className="w-10 h-10 rounded-md object-cover shrink-0"
                  />
                ) : att.kind === 'pdf' ? (
                  <div className="w-10 h-10 rounded-md bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 flex items-center justify-center shrink-0">
                    <FileText className="w-5 h-5 text-rose-600 dark:text-rose-400" />
                  </div>
                ) : att.kind === 'docx' ? (
                  <div className="w-10 h-10 rounded-md bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 flex items-center justify-center shrink-0">
                    <FileText className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                  </div>
                ) : att.kind === 'pptx' ? (
                  <div className="w-10 h-10 rounded-md bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 flex items-center justify-center shrink-0">
                    <Presentation className="w-5 h-5 text-amber-600 dark:text-amber-400" />
                  </div>
                ) : att.kind === 'text' ? (
                  <div className="w-10 h-10 rounded-md bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 flex items-center justify-center shrink-0">
                    <FileText className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                  </div>
                ) : (
                  <div className="w-10 h-10 rounded-md bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800 flex items-center justify-center shrink-0">
                    <Music className="w-5 h-5 text-sky-600 dark:text-sky-400" />
                  </div>
                )}

                <div className="min-w-0">
                  <div className="text-xs font-medium text-slate-800 dark:text-slate-100 truncate">
                    {att.name}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    {getFileBadgeLabel(att.name, att.kind)} · {formatBytes(att.size)}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => removeAttachment(att.id)}
                  aria-label={`Remove ${att.name}`}
                  className="absolute top-1.5 right-1.5 p-0.5 text-slate-400 hover:text-slate-800 dark:hover:text-white rounded cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Live Talk Bar, Recording Bar, or Standard Composer */}
        {isLiveTalkActive ? (
          <LiveTalkStatusBar
            liveTalkStatus={liveTalkStatus}
            subscribeLiveTranscript={subscribeLiveTranscript}
            getLiveTranscriptSnapshot={getLiveTranscriptSnapshot}
            onEndLiveTalk={onEndLiveTalk}
          />
        ) : isRecording ? (
          <RecordingStatusBar
            subscribeRecorderStatus={subscribeRecorderStatus}
            getRecorderStatusSnapshot={getRecorderStatusSnapshot}
            onCancelRecording={onCancelRecording}
            onSendVoice={() => void handleStopAndSendVoice()}
          />
        ) : (
          <form
            onSubmit={handleSubmit}
            className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl p-2 focus-within:bg-white dark:focus-within:bg-slate-800 focus-within:border-sky-600 dark:focus-within:border-sky-500 transition-colors min-w-0 space-y-1.5"
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*,audio/*,application/pdf,.doc,.docx,.ppt,.pptx,.txt,.md,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation"
              onChange={handleFilesSelected}
              className="hidden"
            />

            <textarea
              rows={1}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                onUserActivity?.();
              }}
              onKeyDown={handleKeyDown}
              placeholder="Ask a study question, drop notes, PDFs, or audio..."
              className="w-full min-w-0 resize-none bg-transparent py-1 px-1.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-400 focus:outline-none max-h-36"
            />

            <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-slate-200/70 dark:border-slate-700/70 min-w-0">
              <div className="flex items-center gap-1 min-w-0 overflow-x-auto no-scrollbar">
                <button
                  type="button"
                  disabled={isExtracting}
                  onClick={() => fileInputRef.current?.click()}
                  title="Attach photo, PDF, Word, PowerPoint, text, or audio file"
                  aria-label="Attach photo, PDF, Word, PowerPoint, text, or audio file"
                  className="inline-flex items-center justify-center w-8 h-8 sm:w-9 sm:h-9 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-slate-700 rounded-lg transition-colors shrink-0 cursor-pointer disabled:opacity-50"
                >
                  {isExtracting ? (
                    <Loader2 className="w-4 h-4 animate-spin text-sky-600 dark:text-sky-400" />
                  ) : (
                    <Paperclip className="w-4 h-4" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onUserActivity?.();
                    onStartRecording();
                  }}
                  title="Record spoken question"
                  aria-label="Record spoken question"
                  className="inline-flex items-center justify-center w-8 h-8 sm:w-9 sm:h-9 text-slate-500 dark:text-slate-400 hover:text-sky-700 dark:hover:text-sky-300 hover:bg-sky-50 dark:hover:bg-slate-700 rounded-lg transition-colors shrink-0 cursor-pointer"
                >
                  <Mic className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onUserActivity?.();
                    onStartLiveTalk();
                  }}
                  title="Start Live Talk (hands-free multilingual voice conversation)"
                  aria-label="Live Talk"
                  className="inline-flex items-center justify-center gap-1.5 h-8 sm:h-9 px-2 sm:px-2.5 text-slate-600 dark:text-slate-300 hover:text-sky-700 dark:hover:text-sky-300 hover:bg-sky-50 dark:hover:bg-slate-700 rounded-lg transition-colors shrink-0 cursor-pointer whitespace-nowrap"
                >
                  <Headphones className="w-4 h-4 shrink-0" />
                  <span className="hidden sm:inline text-xs font-medium">Live Talk</span>
                </button>

                <span
                  aria-hidden="true"
                  className="h-4 w-px bg-slate-200 dark:bg-slate-700 mx-0.5 shrink-0"
                />

                <button
                  type="button"
                  disabled={isSending || isExtracting}
                  onClick={() => void handleQuizMeClick()}
                  title="Generate a 5-question multiple-choice quiz on your topic or notes"
                  aria-label="Quiz Me"
                  className="inline-flex items-center justify-center gap-1.5 h-8 sm:h-9 px-2.5 text-slate-700 dark:text-slate-200 hover:text-sky-700 dark:hover:text-sky-300 hover:bg-sky-50 dark:hover:bg-slate-700 rounded-lg transition-colors shrink-0 cursor-pointer whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <ListChecks className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                  <span className="text-xs font-medium">Quiz Me</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onUserActivity?.();
                    onToggleSketchpad();
                  }}
                  aria-pressed={isSketchpadOpen}
                  title="Open Concept Diagram & Sketchpad"
                  aria-label="Draw / Diagram"
                  className={`inline-flex items-center justify-center gap-1.5 h-8 sm:h-9 px-2.5 rounded-lg transition-colors shrink-0 cursor-pointer whitespace-nowrap ${
                    isSketchpadOpen
                      ? 'bg-sky-100 text-sky-900 dark:bg-sky-900/60 dark:text-sky-200'
                      : 'text-slate-700 dark:text-slate-200 hover:text-sky-700 dark:hover:text-sky-300 hover:bg-sky-50 dark:hover:bg-slate-700'
                  }`}
                >
                  <PenTool className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                  <span className="text-xs font-medium sm:hidden">Draw</span>
                  <span className="hidden sm:inline text-xs font-medium">Draw / Diagram</span>
                </button>
              </div>

              <button
                type="submit"
                disabled={isSending || isExtracting || (!text.trim() && attachments.length === 0)}
                aria-label="Send message"
                className="inline-flex items-center justify-center w-9 h-9 text-white bg-slate-900 dark:bg-indigo-600 rounded-lg hover:bg-slate-800 dark:hover:bg-indigo-500 disabled:opacity-40 disabled:cursor-not-allowed transition-colors shrink-0 cursor-pointer"
              >
                <Send className="w-4 h-4" />
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
});
