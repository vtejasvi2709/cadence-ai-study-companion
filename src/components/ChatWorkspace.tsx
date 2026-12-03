import {
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
  Suspense,
  createContext,
  isValidElement,
  lazy,
  memo,
  useCallback,
  useContext,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import {
  AlertCircle,
  ArrowDown,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Download,
  FileText,
  Loader2,
  Music,
  Pause,
  Play,
  Presentation,
  RotateCw,
  Search,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import type { ChatMessage, PomodoroMode } from '../types/study';
import { getFileBadgeLabel } from '../lib/documentExtractor';
import { buildExportableSvgString, renderSafeSvgToReact } from '../lib/svgSanitizer';
import {
  useAudioPlaybackTime,
  type AudioTimeSnapshot,
} from '../hooks/useSpeechSynthesis';
import studyWorkspaceBannerUrl from '../assets/images/study_workspace_banner_1795326453573.jpg';

const BreakQuizCard = lazy(() =>
  import('./BreakQuizCard').then((m) => ({ default: m.BreakQuizCard }))
);
const MermaidDiagram = lazy(() =>
  import('./MermaidDiagram').then((m) => ({ default: m.MermaidDiagram }))
);

const BASE_REMARK_PLUGINS = [remarkGfm, remarkMath];
const BASE_REHYPE_PLUGINS: NonNullable<ComponentProps<typeof ReactMarkdown>['rehypePlugins']> = [
  rehypeKatex,
];

interface ChatWorkspaceProps {
  messages: ChatMessage[];
  mode: PomodoroMode;
  activeTopic: string;
  isSending: boolean;
  isGeneratingVisual?: boolean;
  errorMessage: string | null;
  activeAudioMessageId: string | null;
  isAudioPlaying: boolean;
  subscribeAudioTime: (listener: () => void) => () => void;
  getAudioTimeSnapshot: () => AudioTimeSnapshot;
  loadingMessageId: string | null;
  speechSupported: boolean;
  needsEmailVerification: boolean;
  isSearchOpen: boolean;
  onCloseSearch: () => void;
  onResendVerification: () => void;
  onRefreshVerification: () => void;
  onSpeakMessage: (id: string, text: string) => void;
  onSpeakSection: (id: string, fullText: string, sectionText: string) => void;
  onTogglePlayPause: (id: string) => void;
  onSeekAudio: (seconds: number) => void;
  onQuickPrompt: (prompt: string) => void;
  onResendMessage: (message: ChatMessage) => void;
  onRetryMessage: (message: ChatMessage) => void;
  onDismissError?: () => void;
}

interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function shouldSkipHighlightNode(node: HastNode): boolean {
  if (node.type !== 'element') return false;
  const tag = node.tagName || '';
  if (tag === 'mark' || tag === 'svg' || tag === 'style' || tag === 'script' || tag === 'math') {
    return true;
  }
  const classNames = node.properties?.className;
  if (Array.isArray(classNames)) {
    if (
      classNames.includes('language-mermaid') ||
      classNames.includes('katex') ||
      classNames.includes('katex-html') ||
      classNames.includes('katex-mathml')
    ) {
      return true;
    }
  }
  return false;
}

function highlightHastTree(node: HastNode, query: string, lowerQuery: string): void {
  if (!node.children || shouldSkipHighlightNode(node)) return;

  const escaped = escapeRegExp(query);
  const splitRegex = new RegExp(`(${escaped})`, 'gi');
  const nextChildren: HastNode[] = [];

  for (const child of node.children) {
    if (child.type === 'text' && typeof child.value === 'string') {
      if (!child.value.toLowerCase().includes(lowerQuery)) {
        nextChildren.push(child);
        continue;
      }
      const parts = child.value.split(splitRegex);
      for (let i = 0; i < parts.length; i += 1) {
        const part = parts[i];
        if (!part) continue;
        if (i % 2 === 1) {
          nextChildren.push({
            type: 'element',
            tagName: 'mark',
            properties: {
              dataChatMatch: 'true',
              className: ['chat-search-match'],
            },
            children: [{ type: 'text', value: part }],
          });
        } else {
          nextChildren.push({ type: 'text', value: part });
        }
      }
    } else {
      highlightHastTree(child, query, lowerQuery);
      nextChildren.push(child);
    }
  }

  node.children = nextChildren;
}

function renderHighlightedUserText(text: string, query: string) {
  const trimmed = query.trim();
  if (!trimmed || !text.toLowerCase().includes(trimmed.toLowerCase())) {
    return text;
  }
  const parts = text.split(new RegExp(`(${escapeRegExp(trimmed)})`, 'gi'));
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <mark
        key={idx}
        data-chat-match="true"
        className="chat-search-match chat-search-match-user"
      >
        {part}
      </mark>
    ) : (
      part
    )
  );
}

const DEFAULT_STARTER_PROMPTS = [
  'Hey Cadence! I am studying Calculus — can we talk through integration by parts?',
  'Walk me through how photosynthesis works with a visual flowchart.',
  'I am reviewing lecture slides today — help me talk through the big ideas once I upload my PDF.',
];

function formatAudioClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const whole = Math.floor(seconds);
  const m = Math.floor(whole / 60);
  const s = whole % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function triggerBlobDownload(url: string, filename: string, revokeAfter = false): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  if (revokeAfter) {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

async function downloadGeneratedPng(
  base64Data: string,
  mimeType: string,
  svgContent?: string
): Promise<void> {
  const filename = `cadence-visual-${Date.now()}.png`;

  if (svgContent && svgContent.trim()) {
    try {
      const exportable = buildExportableSvgString(svgContent, 1600, 1000);
      if (exportable) {
        const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
          exportable.svgString
        )}`;
        const img = new Image();
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error('SVG rasterization failed'));
          img.src = svgDataUrl;
        });
        const canvas = document.createElement('canvas');
        canvas.width = exportable.width;
        canvas.height = exportable.height;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          const blob = await new Promise<Blob | null>((resolve) =>
            canvas.toBlob(resolve, 'image/png')
          );
          if (blob) {
            const objectUrl = URL.createObjectURL(blob);
            triggerBlobDownload(objectUrl, filename, true);
            return;
          }
        }
      }
    } catch {
      // Fall back to direct SVG download if canvas export fails
      const blob = new Blob([svgContent], { type: 'image/svg+xml;charset=utf-8' });
      const objectUrl = URL.createObjectURL(blob);
      triggerBlobDownload(objectUrl, `cadence-visual-${Date.now()}.svg`, true);
      return;
    }
  }

  const safeMime = mimeType && mimeType.startsWith('image/') ? mimeType : 'image/png';
  const dataUrl = `data:${safeMime};base64,${base64Data}`;

  if (safeMime === 'image/png') {
    triggerBlobDownload(dataUrl, filename);
    return;
  }

  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Image conversion failed'));
      img.src = dataUrl;
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || 1024;
    canvas.height = img.naturalHeight || 768;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(img, 0, 0);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/png')
      );
      if (blob) {
        const objectUrl = URL.createObjectURL(blob);
        triggerBlobDownload(objectUrl, filename, true);
        return;
      }
    }
  } catch {
    // Fallback to direct data URL download
  }
  triggerBlobDownload(dataUrl, filename);
}

interface MessageSpeakContextValue {
  speechSupported: boolean;
  onSpeakSection?: (snippet: string) => void;
}

const MessageSpeakContext = createContext<MessageSpeakContextValue>({
  speechSupported: false,
});

const InsideSpeakableContext = createContext(false);

function collectReadableTextNodes(root: HTMLElement): {
  fullText: string;
  entries: Array<{ node: Text; start: number; end: number }>;
} {
  const entries: Array<{ node: Text; start: number; end: number }> = [];
  let fullText = '';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (
        parent.closest('[data-speak-trigger="true"]') ||
        parent.closest('.katex-mathml')
      ) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const val = textNode.nodeValue || '';
    if (val.length > 0) {
      const start = fullText.length;
      fullText += val;
      entries.push({ node: textNode, start, end: fullText.length });
    }
    current = walker.nextNode();
  }
  return { fullText, entries };
}

function getCaretOffsetInEntries(
  e: MouseEvent<HTMLElement>,
  entries: Array<{ node: Text; start: number; end: number }>
): number | null {
  let targetNode: Node | null = null;
  let targetOffset = 0;

  if (typeof document.caretRangeFromPoint === 'function') {
    const range = document.caretRangeFromPoint(e.clientX, e.clientY);
    if (range) {
      targetNode = range.startContainer;
      targetOffset = range.startOffset;
    }
  } else {
    const docWithCaretPos = document as Document & {
      caretPositionFromPoint?: (
        x: number,
        y: number
      ) => { offsetNode: Node; offset: number } | null;
    };
    const pos = docWithCaretPos.caretPositionFromPoint?.(e.clientX, e.clientY);
    if (pos) {
      targetNode = pos.offsetNode;
      targetOffset = pos.offset;
    }
  }

  if (!targetNode) return null;
  const entry = entries.find((item) => item.node === targetNode);
  if (!entry) return null;
  return entry.start + targetOffset;
}

function extractSentenceAtOffset(fullText: string, offset: number): string {
  if (!fullText.trim()) return '';
  const safeOffset = Math.max(0, Math.min(offset, fullText.length - 1));

  type IntlWithSegmenter = typeof Intl & {
    Segmenter?: new (
      locales?: string | string[],
      options?: { granularity: 'sentence' | 'word' | 'grapheme' }
    ) => {
      segment(input: string): Iterable<{ segment: string; index: number }>;
    };
  };

  const SegmenterClass = (Intl as IntlWithSegmenter).Segmenter;
  if (SegmenterClass) {
    try {
      const segmenter = new SegmenterClass(undefined, { granularity: 'sentence' });
      for (const seg of segmenter.segment(fullText)) {
        const end = seg.index + seg.segment.length;
        if (safeOffset >= seg.index && safeOffset < end) {
          const cleaned = seg.segment.trim();
          if (cleaned) return cleaned;
        }
      }
    } catch {
      // Fallback to regex segmentation below
    }
  }

  const sentenceRegex = /[^.!?।。！？\n]+(?:[.!?।。！？]+|$)/g;
  let match: RegExpExecArray | null = sentenceRegex.exec(fullText);
  while (match) {
    const start = match.index;
    const end = start + match[0].length;
    if (safeOffset >= start && safeOffset <= end) {
      const cleaned = match[0].trim();
      if (cleaned) return cleaned;
    }
    match = sentenceRegex.exec(fullText);
  }

  return fullText.trim();
}

function SpeakableBlock({
  tag,
  nestedBlock,
  children,
  className,
  styleVariant = 'prose',
}: {
  tag: 'p' | 'li' | 'h1' | 'h2' | 'h3' | 'blockquote';
  nestedBlock?: boolean;
  children?: ReactNode;
  className?: string;
  styleVariant?: 'prose' | 'list' | 'blockquote';
}) {
  const { speechSupported, onSpeakSection } = useContext(MessageSpeakContext);
  const isInsideSpeakable = useContext(InsideSpeakableContext);
  const blockRef = useRef<HTMLElement | null>(null);

  const shouldSkipWrap =
    !speechSupported || !onSpeakSection || (tag === 'p' && isInsideSpeakable);

  const handleClick = (e: MouseEvent<HTMLElement>) => {
    if (!onSpeakSection) return;
    const selection = window.getSelection()?.toString().trim();
    if (selection) return;
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest('a, button, pre, .mermaid-container, input')) return;

    const rootEl = blockRef.current;
    if (!rootEl) return;
    const { fullText, entries } = collectReadableTextNodes(rootEl);
    if (!fullText.trim()) return;

    const offset = getCaretOffsetInEntries(e, entries);
    const snippet =
      offset !== null ? extractSentenceAtOffset(fullText, offset) : fullText.trim();
    if (snippet) {
      onSpeakSection(snippet);
    }
  };

  const handleIconClick = (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (!onSpeakSection) return;
    const rootEl = blockRef.current;
    if (!rootEl) return;
    const { fullText } = collectReadableTextNodes(rootEl);
    const cleaned = fullText.trim();
    if (cleaned) {
      onSpeakSection(cleaned);
    }
  };

  if (shouldSkipWrap) {
    const PlainTag = tag;
    return <PlainTag className={className}>{children}</PlainTag>;
  }

  const spacingClass =
    styleVariant === 'list'
      ? 'relative pr-7 rounded-md transition-colors hover:bg-sky-50/50 dark:hover:bg-slate-800/70 cursor-pointer'
      : styleVariant === 'blockquote'
        ? 'relative pr-8 transition-colors hover:bg-sky-50/50 dark:hover:bg-slate-800/70 cursor-pointer'
        : 'relative px-1.5 -mx-1.5 pr-7 py-0.5 rounded-md transition-colors hover:bg-sky-50/50 dark:hover:bg-slate-800/70 cursor-pointer';

  const mergedClassName = className ? `${spacingClass} ${className}` : spacingClass;
  const Tag = tag;

  const finalElement = (
    <Tag
      ref={blockRef as never}
      onClick={handleClick}
      className={`group/speakable ${mergedClassName}`}
    >
      {children}
      <button
        type="button"
        data-speak-trigger="true"
        onClick={handleIconClick}
        aria-label="Play audio from this section"
        title="Play audio from here"
        className="absolute right-1 top-1 inline-flex items-center justify-center w-6 h-6 rounded text-slate-400 hover:text-sky-700 hover:bg-sky-100/80 dark:text-slate-400 dark:hover:text-sky-300 dark:hover:bg-slate-700/80 opacity-65 sm:opacity-0 sm:group-hover/speakable:opacity-100 focus-visible:opacity-100 transition-opacity cursor-pointer"
      >
        <Volume2 className="w-3.5 h-3.5" />
      </button>
    </Tag>
  );

  if (nestedBlock) {
    return (
      <InsideSpeakableContext.Provider value={true}>
        {finalElement}
      </InsideSpeakableContext.Provider>
    );
  }

  return finalElement;
}

const MARKDOWN_COMPONENTS: NonNullable<ComponentProps<typeof ReactMarkdown>['components']> = {
  p({ children, className }) {
    return (
      <SpeakableBlock tag="p" className={className}>
        {children}
      </SpeakableBlock>
    );
  },
  li({ children, className }) {
    return (
      <SpeakableBlock tag="li" nestedBlock styleVariant="list" className={className}>
        {children}
      </SpeakableBlock>
    );
  },
  ul({ children, className }) {
    return (
      <InsideSpeakableContext.Provider value={false}>
        <ul className={className}>{children}</ul>
      </InsideSpeakableContext.Provider>
    );
  },
  ol({ children, className }) {
    return (
      <InsideSpeakableContext.Provider value={false}>
        <ol className={className}>{children}</ol>
      </InsideSpeakableContext.Provider>
    );
  },
  h1({ children, className }) {
    return (
      <SpeakableBlock tag="h1" className={className}>
        {children}
      </SpeakableBlock>
    );
  },
  h2({ children, className }) {
    return (
      <SpeakableBlock tag="h2" className={className}>
        {children}
      </SpeakableBlock>
    );
  },
  h3({ children, className }) {
    return (
      <SpeakableBlock tag="h3" className={className}>
        {children}
      </SpeakableBlock>
    );
  },
  blockquote({ children, className }) {
    return (
      <SpeakableBlock tag="blockquote" nestedBlock styleVariant="blockquote" className={className}>
        {children}
      </SpeakableBlock>
    );
  },
  pre({ children }) {
    const child = Array.isArray(children) ? children[0] : children;
    if (
      isValidElement<{ className?: string }>(child) &&
      /language-mermaid/.test(child.props?.className || '')
    ) {
      return <>{children}</>;
    }
    return <pre>{children}</pre>;
  },
  code({ className, children, ...props }) {
    const match = /language-(\w+)/.exec(className || '');
    if (match && match[1] === 'mermaid') {
      return (
        <Suspense
          fallback={
            <div className="my-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl p-6 text-center text-xs text-slate-500 dark:text-slate-400">
              Loading flowchart...
            </div>
          }
        >
          <MermaidDiagram chart={String(children).replace(/\n$/, '')} />
        </Suspense>
      );
    }
    return (
      <code className={className} {...props}>
        {children}
      </code>
    );
  },
};

const UserMessageCard = memo(function UserMessageCard({
  msg,
  activeQuery,
  isSending,
  onResendMessage,
  onRetryMessage,
}: {
  msg: ChatMessage;
  activeQuery: string;
  isSending: boolean;
  onResendMessage: (message: ChatMessage) => void;
  onRetryMessage: (message: ChatMessage) => void;
}) {
  const timeStr = useMemo(
    () =>
      new Date(msg.createdAtMs).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      }),
    [msg.createdAtMs]
  );

  return (
    <div className="group flex justify-end study-message-card">
      <div className="max-w-[88%] sm:max-w-[78%] space-y-2 min-w-0">
        {msg.attachments && msg.attachments.length > 0 && (
          <div className="flex flex-wrap justify-end gap-2">
            {msg.attachments.map((att) => (
              <div
                key={att.id}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg overflow-hidden max-w-[220px]"
              >
                {att.kind === 'image' && att.previewUrl ? (
                  <img
                    src={att.previewUrl}
                    alt={att.name}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    className="w-full h-32 object-cover"
                  />
                ) : att.kind === 'audio' && att.previewUrl ? (
                  <div className="p-2.5 space-y-1.5">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 truncate">
                      <Music className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                      <span className="truncate">{att.name}</span>
                    </div>
                    <audio
                      controls
                      preload="metadata"
                      src={att.previewUrl}
                      className="w-48 h-8"
                    />
                  </div>
                ) : (
                  <div className="px-3 py-2 flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
                    {att.kind === 'pptx' ? (
                      <Presentation className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                    ) : att.kind === 'docx' ? (
                      <FileText className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                    ) : att.kind === 'text' ? (
                      <FileText className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    ) : (
                      <FileText className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                    )}
                    <span
                      className={`text-[10px] font-semibold px-1.5 py-0.5 rounded shrink-0 ${
                        att.kind === 'pptx'
                          ? 'bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800'
                          : att.kind === 'docx'
                            ? 'bg-blue-50 text-blue-700 border border-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-800'
                            : att.kind === 'text'
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800'
                              : 'bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800'
                      }`}
                    >
                      {getFileBadgeLabel(att.name, att.kind)}
                    </span>
                    <span className="truncate">{att.name}</span>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {(!msg.attachments || msg.attachments.length === 0) &&
          msg.attachmentLabels &&
          msg.attachmentLabels.length > 0 && (
            <div className="flex flex-wrap justify-end gap-2 text-xs text-slate-500 dark:text-slate-400">
              {msg.attachmentLabels.map((label, idx) => (
                <span key={idx}>
                  Attached: {label}
                  {idx < msg.attachmentLabels!.length - 1 ? ' ·' : ''}
                </span>
              ))}
            </div>
          )}

        {(() => {
          const hasText = msg.text.trim().length > 0;
          const hasAnyAttachment = Boolean(
            (msg.attachments && msg.attachments.length > 0) ||
              (msg.attachmentLabels && msg.attachmentLabels.length > 0)
          );
          if (!hasText && hasAnyAttachment) return null;
          return (
            <div
              className={`bg-slate-900 dark:bg-indigo-600 text-white px-4 py-3 rounded-xl rounded-br-xs text-sm leading-relaxed whitespace-pre-wrap break-words ${
                msg.sendFailed ? 'ring-1 ring-rose-400/80' : ''
              }`}
            >
              {renderHighlightedUserText(msg.text, activeQuery)}
            </div>
          );
        })()}

        <div className="flex items-center justify-end gap-2 flex-wrap text-[11px] text-slate-400 dark:text-slate-400">
          {msg.sendFailed ? (
            <div className="inline-flex items-center gap-1.5 text-rose-700 dark:text-rose-400">
              <AlertCircle className="w-3 h-3 shrink-0" />
              <span className="truncate max-w-[220px]" title={msg.errorReason || 'Failed to send'}>
                {msg.errorReason || 'Failed to send'}
              </span>
              <button
                type="button"
                disabled={isSending}
                onClick={() => onRetryMessage(msg)}
                aria-label="Retry sending message"
                className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-rose-800 bg-rose-50 border border-rose-200 rounded-md hover:bg-rose-100 dark:text-rose-200 dark:bg-rose-950/60 dark:border-rose-800 dark:hover:bg-rose-900/60 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <RotateCw className="w-3 h-3" />
                <span>Retry</span>
              </button>
            </div>
          ) : (
            <>
              {(Boolean(msg.attachments && msg.attachments.length > 0) ||
                (msg.text.trim().length > 0 && !(msg.attachmentLabels && msg.attachmentLabels.length > 0))) && (
                <button
                  type="button"
                  disabled={isSending}
                  onClick={() => onResendMessage(msg)}
                  title="Resend message"
                  aria-label="Resend this message"
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-slate-800 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity duration-150 cursor-pointer disabled:opacity-0 group-hover:disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <RotateCw className="w-3 h-3" />
                  <span>Resend</span>
                </button>
              )}
              <span>You · {timeStr}</span>
            </>
          )}
        </div>
      </div>
    </div>
  );
});

const AudioScrubberBar = memo(function AudioScrubberBar({
  messageId,
  isAudioPlaying,
  subscribeAudioTime,
  getAudioTimeSnapshot,
  onTogglePlayPause,
  onSeekAudio,
}: {
  messageId: string;
  isAudioPlaying: boolean;
  subscribeAudioTime: (listener: () => void) => () => void;
  getAudioTimeSnapshot: () => AudioTimeSnapshot;
  onTogglePlayPause: (id: string) => void;
  onSeekAudio: (seconds: number) => void;
}) {
  const { currentTime: audioCurrentTime, duration: audioDuration } = useAudioPlaybackTime(
    subscribeAudioTime,
    getAudioTimeSnapshot
  );
  const scrubberMax = audioDuration > 0 ? audioDuration : Math.max(audioCurrentTime, 1);
  const scrubberVal = Math.min(audioCurrentTime, scrubberMax);

  return (
    <div className="flex items-center gap-2.5 px-3 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg">
      <button
        type="button"
        onClick={() => onTogglePlayPause(messageId)}
        aria-label={isAudioPlaying ? 'Pause audio' : 'Play audio'}
        className="inline-flex items-center justify-center w-7 h-7 rounded-md bg-sky-600 text-white hover:bg-sky-700 transition-colors shrink-0 cursor-pointer"
      >
        {isAudioPlaying ? (
          <Pause className="w-3.5 h-3.5 fill-current" />
        ) : (
          <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
        )}
      </button>

      <input
        type="range"
        min={0}
        max={scrubberMax}
        step={0.05}
        value={scrubberVal}
        onChange={(e) => onSeekAudio(Number(e.target.value))}
        aria-label="Seek audio playback timeline"
        className="flex-1 min-w-0 h-1.5 accent-sky-600 cursor-pointer"
      />

      <span className="font-mono text-[11px] text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap shrink-0">
        {formatAudioClock(audioCurrentTime)} / {formatAudioClock(audioDuration)}
      </span>
    </div>
  );
});

const AssistantMessageCard = memo(function AssistantMessageCard({
  msg,
  isAudioActive,
  isAudioPlaying,
  subscribeAudioTime,
  getAudioTimeSnapshot,
  isLoadingVoice,
  speechSupported,
  searchHighlightQuery,
  onSpeakMessage,
  onSpeakSection,
  onTogglePlayPause,
  onSeekAudio,
  onQuickPrompt,
}: {
  msg: ChatMessage;
  isAudioActive: boolean;
  isAudioPlaying: boolean;
  subscribeAudioTime: (listener: () => void) => () => void;
  getAudioTimeSnapshot: () => AudioTimeSnapshot;
  isLoadingVoice: boolean;
  speechSupported: boolean;
  searchHighlightQuery: string;
  onSpeakMessage: (id: string, text: string) => void;
  onSpeakSection: (id: string, fullText: string, sectionText: string) => void;
  onTogglePlayPause: (id: string) => void;
  onSeekAudio: (seconds: number) => void;
  onQuickPrompt: (prompt: string) => void;
}) {
  const timeStr = useMemo(
    () =>
      new Date(msg.createdAtMs).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      }),
    [msg.createdAtMs]
  );

  const markdownRehypePlugins = useMemo(() => {
    if (!searchHighlightQuery) return BASE_REHYPE_PLUGINS;
    const lower = searchHighlightQuery.toLowerCase();
    return [
      rehypeKatex,
      () => (tree: unknown) => {
        highlightHastTree(tree as HastNode, searchHighlightQuery, lower);
      },
    ] as NonNullable<ComponentProps<typeof ReactMarkdown>['rehypePlugins']>;
  }, [searchHighlightQuery]);

  const svgContent = msg.generatedImage?.svgContent;
  const svgPrompt = msg.generatedImage?.prompt;
  const renderedSafeSvg = useMemo(
    () =>
      svgContent
        ? renderSafeSvgToReact(svgContent, {
            ariaLabel: svgPrompt || 'Generated study diagram',
            className: 'w-full h-auto max-h-[440px] block',
          })
        : null,
    [svgContent, svgPrompt]
  );

  const handleSpeakSectionSnippet = useCallback(
    (snippet: string) => {
      onSpeakSection(msg.id, msg.text, snippet);
    },
    [msg.id, msg.text, onSpeakSection]
  );

  const speakContextValue = useMemo(
    () => ({
      speechSupported,
      onSpeakSection: handleSpeakSectionSnippet,
    }),
    [speechSupported, handleSpeakSectionSnippet]
  );

  return (
    <div className="flex justify-start study-message-card">
      <div className="w-full min-w-0 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-4 sm:px-5 py-3.5 sm:py-4 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-2 flex-wrap min-w-0">
            <span className="font-semibold text-slate-800 dark:text-slate-100">Cadence</span>
            {msg.isCheckIn && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-medium text-emerald-700 dark:text-emerald-400">Break Check-In</span>
              </>
            )}
            {msg.isNudge && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-medium text-sky-700 dark:text-sky-400">Inactivity Check-In</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span>{timeStr}</span>
          </div>

          {speechSupported && (
            <button
              type="button"
              onClick={() => onSpeakMessage(msg.id, msg.text)}
              aria-label={
                isAudioActive
                  ? 'Stop reading aloud'
                  : isLoadingVoice
                    ? 'Generating audio, click to cancel'
                    : 'Read reply aloud'
              }
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                isAudioActive || isLoadingVoice
                  ? 'bg-sky-100 text-sky-900 dark:bg-sky-900/60 dark:text-sky-200'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white'
              }`}
            >
              {isAudioActive ? (
                <>
                  <Square className="w-3 h-3 fill-current" />
                  <span>Stop</span>
                </>
              ) : isLoadingVoice ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Generating...</span>
                </>
              ) : (
                <>
                  <Volume2 className="w-3.5 h-3.5" />
                  <span>Listen</span>
                </>
              )}
            </button>
          )}
        </div>

        {isAudioActive && (
          <AudioScrubberBar
            messageId={msg.id}
            isAudioPlaying={isAudioPlaying}
            subscribeAudioTime={subscribeAudioTime}
            getAudioTimeSnapshot={getAudioTimeSnapshot}
            onTogglePlayPause={onTogglePlayPause}
            onSeekAudio={onSeekAudio}
          />
        )}

        <MessageSpeakContext.Provider value={speakContextValue}>
          <div className="study-prose min-w-0 break-words">
            <ReactMarkdown
              remarkPlugins={BASE_REMARK_PLUGINS}
              rehypePlugins={markdownRehypePlugins}
              components={MARKDOWN_COMPONENTS}
            >
              {msg.text}
            </ReactMarkdown>
          </div>
        </MessageSpeakContext.Provider>

        {msg.generatedImage && (
          <div className="space-y-2.5 pt-1">
            <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white overflow-hidden">
              {msg.generatedImage.svgContent ? (
                <div className="w-full p-2 sm:p-3 flex items-center justify-center bg-white">
                  {renderedSafeSvg || (
                    <div className="py-8 px-4 text-center text-xs text-slate-500">
                      Diagram preview unavailable. Ask Cadence to regenerate or adjust this diagram.
                    </div>
                  )}
                </div>
              ) : (
                <img
                  src={`data:${msg.generatedImage.mimeType};base64,${msg.generatedImage.base64Data}`}
                  alt={msg.generatedImage.prompt || 'Generated study visual'}
                  loading="lazy"
                  decoding="async"
                  className="w-full max-w-full max-h-[440px] object-contain mx-auto block"
                />
              )}
            </div>
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Ask to edit colors, labels, or details in your next message.
              </span>
              <button
                type="button"
                onClick={() =>
                  void downloadGeneratedPng(
                    msg.generatedImage!.base64Data,
                    msg.generatedImage!.mimeType,
                    msg.generatedImage!.svgContent
                  )
                }
                aria-label="Download PNG"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                <span>Download PNG</span>
              </button>
            </div>
          </div>
        )}

        {msg.quiz && (
          <Suspense fallback={null}>
            <BreakQuizCard
              quiz={msg.quiz}
              isBreakCheckIn={Boolean(msg.isCheckIn)}
              onDiscussQuiz={onQuickPrompt}
            />
          </Suspense>
        )}
      </div>
    </div>
  );
});

export const ChatWorkspace = memo(function ChatWorkspace({
  messages,
  mode,
  activeTopic,
  isSending,
  isGeneratingVisual = false,
  errorMessage,
  activeAudioMessageId,
  isAudioPlaying,
  subscribeAudioTime,
  getAudioTimeSnapshot,
  loadingMessageId,
  speechSupported,
  needsEmailVerification,
  isSearchOpen,
  onCloseSearch,
  onResendVerification,
  onRefreshVerification,
  onSpeakMessage,
  onSpeakSection,
  onTogglePlayPause,
  onSeekAudio,
  onQuickPrompt,
  onResendMessage,
  onRetryMessage,
  onDismissError,
}: ChatWorkspaceProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const hadSearchMarksRef = useRef(false);
  const lastScrolledMatchRef = useRef<{ query: string; index: number; trigger: number }>({
    query: '',
    index: -1,
    trigger: 0,
  });

  const [bannerError, setBannerError] = useState(false);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const [totalMatches, setTotalMatches] = useState(0);
  const [scrollTrigger, setScrollTrigger] = useState(0);

  const activeQuery = isSearchOpen ? searchQuery.trim() : '';
  const deferredQuery = useDeferredValue(activeQuery);
  const lowerDeferredQuery = useMemo(() => deferredQuery.toLowerCase(), [deferredQuery]);
  const prevMessageCountRef = useRef(messages.length);

  const updateScrollButtonVisibility = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowScrollToBottom(distanceFromBottom > 150);
  }, []);

  const handleContainerScroll = useCallback(() => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      updateScrollButtonVisibility();
    });
  }, [updateScrollButtonVisibility]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const prevCount = prevMessageCountRef.current;
    prevMessageCountRef.current = messages.length;
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom <= 250) {
      el.scrollTo({
        top: el.scrollHeight,
        behavior: prevCount === 0 && messages.length > 1 ? 'auto' : 'smooth',
      });
    }
  }, [messages.length, isSending]);

  useEffect(() => {
    const raf = window.requestAnimationFrame(updateScrollButtonVisibility);
    return () => window.cancelAnimationFrame(raf);
  }, [messages.length, isSending, isSearchOpen, updateScrollButtonVisibility]);

  useEffect(() => {
    window.addEventListener('resize', handleContainerScroll, { passive: true });
    return () => window.removeEventListener('resize', handleContainerScroll);
  }, [handleContainerScroll]);

  useEffect(() => {
    if (isSearchOpen) {
      const id = window.setTimeout(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }, 0);
      return () => window.clearTimeout(id);
    }
    setSearchQuery('');
    setActiveMatchIndex(0);
    setTotalMatches(0);
    lastScrolledMatchRef.current = { query: '', index: -1, trigger: 0 };
    return undefined;
  }, [isSearchOpen]);

  useEffect(() => {
    if (!deferredQuery && !hadSearchMarksRef.current) {
      return;
    }
    const container = scrollContainerRef.current;
    if (!container) return;

    const existingMarks = Array.from(
      container.querySelectorAll<HTMLElement>('mark[data-chat-match="true"]')
    );
    existingMarks.forEach((el) => el.removeAttribute('data-active'));

    if (!deferredQuery) {
      hadSearchMarksRef.current = existingMarks.length > 0;
      setTotalMatches(0);
      return;
    }

    hadSearchMarksRef.current = existingMarks.length > 0;
    setTotalMatches(existingMarks.length);
    if (existingMarks.length === 0) return;

    const clamped =
      ((activeMatchIndex % existingMarks.length) + existingMarks.length) %
      existingMarks.length;

    if (clamped !== activeMatchIndex) {
      setActiveMatchIndex(clamped);
      return;
    }

    const activeEl = existingMarks[clamped];
    activeEl.setAttribute('data-active', 'true');

    const prev = lastScrolledMatchRef.current;
    if (
      prev.query !== deferredQuery ||
      prev.index !== clamped ||
      prev.trigger !== scrollTrigger
    ) {
      const containerRect = container.getBoundingClientRect();
      const elRect = activeEl.getBoundingClientRect();
      const targetTop =
        container.scrollTop +
        (elRect.top - containerRect.top) -
        container.clientHeight / 2 +
        elRect.height / 2;
      container.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
      lastScrolledMatchRef.current = {
        query: deferredQuery,
        index: clamped,
        trigger: scrollTrigger,
      };
    }
  }, [deferredQuery, activeMatchIndex, scrollTrigger, messages]);

  const handleNextMatch = useCallback(() => {
    if (totalMatches === 0) return;
    setActiveMatchIndex((prev) => (prev + 1) % totalMatches);
    setScrollTrigger((n) => n + 1);
  }, [totalMatches]);

  const handlePrevMatch = useCallback(() => {
    if (totalMatches === 0) return;
    setActiveMatchIndex((prev) => (prev - 1 + totalMatches) % totalMatches);
    setScrollTrigger((n) => n + 1);
  }, [totalMatches]);

  const handleScrollToBottom = useCallback(() => {
    const el = scrollContainerRef.current;
    if (el) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    }
  }, []);

  return (
    <div className="relative flex-1 flex flex-col min-h-0 min-w-0 bg-slate-50 dark:bg-slate-950">
      {isSearchOpen && (
        <div className="shrink-0 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-3 sm:px-6 lg:px-10 py-2 z-10">
          <div className="max-w-3xl mx-auto flex items-center gap-1.5 sm:gap-2 min-w-0">
            <div className="relative flex-1 min-w-0 flex items-center">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setActiveMatchIndex(0);
                  setScrollTrigger((n) => n + 1);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (totalMatches > 0) {
                      if (e.shiftKey) {
                        handlePrevMatch();
                      } else {
                        handleNextMatch();
                      }
                    }
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    onCloseSearch();
                  }
                }}
                placeholder="Search chat messages..."
                aria-label="Search chat messages"
                className="w-full min-w-0 pl-8 pr-2.5 py-1.5 text-xs sm:text-sm text-slate-900 dark:text-slate-100 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:bg-white dark:focus:bg-slate-800 focus:border-sky-600 dark:placeholder:text-slate-400"
              />
            </div>

            {activeQuery.length > 0 && (
              <span className="text-[11px] sm:text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0 px-1">
                {totalMatches > 0 ? `${activeMatchIndex + 1} / ${totalMatches}` : '0 / 0'}
              </span>
            )}

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={handlePrevMatch}
                disabled={totalMatches === 0}
                aria-label="Previous match"
                title="Previous match (Shift+Enter)"
                className="inline-flex items-center justify-center w-7 h-7 sm:w-8 sm:h-8 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                <ChevronUp className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleNextMatch}
                disabled={totalMatches === 0}
                aria-label="Next match"
                title="Next match (Enter)"
                className="inline-flex items-center justify-center w-7 h-7 sm:w-8 sm:h-8 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onCloseSearch}
                aria-label="Close search"
                title="Close search (Esc)"
                className="inline-flex items-center justify-center w-7 h-7 sm:w-8 sm:h-8 rounded-md text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      <div
        ref={scrollContainerRef}
        onScroll={handleContainerScroll}
        style={{ overflowAnchor: 'auto' }}
        className="chat-scroll-container flex-1 overflow-y-auto overflow-x-hidden px-3 sm:px-6 lg:px-10 py-4 sm:py-6"
      >
        <div className="max-w-3xl mx-auto space-y-5 sm:space-y-6 min-w-0">
        {needsEmailVerification && (
          <div className="bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800/80 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
              Verify your email address to sync your study sessions and chat history to the cloud.
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onResendVerification}
                className="px-3 py-1.5 text-xs font-medium text-amber-900 dark:text-amber-200 bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 rounded-lg hover:bg-amber-100 dark:hover:bg-amber-900/50 cursor-pointer whitespace-nowrap"
              >
                Resend Email
              </button>
              <button
                type="button"
                onClick={onRefreshVerification}
                className="px-3 py-1.5 text-xs font-medium text-white bg-amber-700 rounded-lg hover:bg-amber-800 cursor-pointer whitespace-nowrap"
              >
                I Verified
              </button>
            </div>
          </div>
        )}

        {messages.length === 0 ? (
          <div className="py-2 sm:py-4 space-y-5 sm:space-y-6">
            {/* Editorial Welcome Header */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
              <div className="relative h-40 sm:h-52 w-full bg-slate-100 dark:bg-slate-800">
                {!bannerError ? (
                  <img
                    src={studyWorkspaceBannerUrl}
                    alt="Minimalist study desk with open geometry notebook and brass timer"
                    fetchPriority="high"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onError={() => setBannerError(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center bg-gradient-to-br from-slate-100 to-sky-50 dark:from-slate-800 dark:to-slate-900 text-slate-500 dark:text-slate-400">
                    <BookOpen className="w-8 h-8 mb-2 text-sky-600 dark:text-sky-400" />
                    <span className="text-xs font-medium">Cadence Workspace</span>
                  </div>
                )}
                <div className="absolute inset-0 bg-gradient-to-t from-slate-900/75 via-slate-900/20 to-transparent" />
                <div className="absolute bottom-4 left-4 right-4 sm:left-5 sm:right-5 text-white">
                  <div className="text-xs font-medium text-sky-200">
                    {mode === 'focus'
                      ? 'Focus Mode Ready'
                      : mode === 'shortBreak'
                        ? 'Short Break'
                        : 'Long Break'}
                    {activeTopic ? ` · ${activeTopic}` : ''}
                  </div>
                  <h1 className="text-lg sm:text-2xl font-semibold tracking-tight mt-0.5 text-balance">
                    What are we diving into today?
                  </h1>
                </div>
              </div>

              <div className="p-4 sm:p-5 space-y-4">
                <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  Chat naturally, drop handwritten notes, lecture PDFs, or audio clips, or tap the mic to talk it out. Cadence adapts to your energy, keeps encrypted long-term memory across sessions, and draws visual flowcharts whenever concepts click better visually.
                </p>

                <div className="space-y-2 pt-1">
                  <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    Start a conversation
                  </div>
                  <div className="grid grid-cols-1 gap-2">
                    {DEFAULT_STARTER_PROMPTS.map((prompt, index) => (
                      <button
                        key={index}
                        type="button"
                        onClick={() => onQuickPrompt(prompt)}
                        className="text-left px-3.5 py-2.5 text-xs sm:text-sm text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-white dark:hover:bg-slate-800/80 hover:border-sky-300 dark:hover:border-sky-500 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer"
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-4 sm:space-y-5">
            {messages.map((msg) => {
              const msgHighlightQuery =
                lowerDeferredQuery && msg.text.toLowerCase().includes(lowerDeferredQuery)
                  ? deferredQuery
                  : '';
              return msg.role === 'user' ? (
                <UserMessageCard
                  key={msg.id}
                  msg={msg}
                  activeQuery={msgHighlightQuery}
                  isSending={isSending}
                  onResendMessage={onResendMessage}
                  onRetryMessage={onRetryMessage}
                />
              ) : (
                <AssistantMessageCard
                  key={msg.id}
                  msg={msg}
                  isAudioActive={activeAudioMessageId === msg.id}
                  isAudioPlaying={activeAudioMessageId === msg.id && isAudioPlaying}
                  subscribeAudioTime={subscribeAudioTime}
                  getAudioTimeSnapshot={getAudioTimeSnapshot}
                  isLoadingVoice={loadingMessageId === msg.id}
                  speechSupported={speechSupported}
                  searchHighlightQuery={msgHighlightQuery}
                  onSpeakMessage={onSpeakMessage}
                  onSpeakSection={onSpeakSection}
                  onTogglePlayPause={onTogglePlayPause}
                  onSeekAudio={onSeekAudio}
                  onQuickPrompt={onQuickPrompt}
                />
              );
            })}

            {isSending && (
              <div
                style={{ overflowAnchor: 'none' }}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-5 py-4 text-sm text-slate-500 dark:text-slate-300 min-h-[58px] flex items-center gap-2.5"
              >
                <span className="inline-block w-2 h-2 rounded-full bg-sky-500 animate-pulse shrink-0" />
                <span>
                  {isGeneratingVisual ? 'Creating your visual...' : 'Cadence is thinking...'}
                </span>
              </div>
            )}
          </div>
        )}

        {errorMessage && (
          <div className="p-3.5 text-xs text-rose-800 dark:text-rose-200 bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 rounded-lg flex items-start justify-between gap-2">
            <span>{errorMessage}</span>
            {onDismissError && (
              <button
                type="button"
                onClick={onDismissError}
                aria-label="Dismiss error"
                className="text-rose-700 hover:text-rose-900 dark:text-rose-300 dark:hover:text-rose-100 shrink-0 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}

          <div ref={bottomRef} style={{ overflowAnchor: 'auto' }} className="h-px w-full" />
        </div>
      </div>

      {showScrollToBottom && (
        <button
          type="button"
          onClick={handleScrollToBottom}
          aria-label="Scroll to latest message"
          title="Scroll to bottom"
          className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 inline-flex items-center justify-center w-9 h-9 rounded-full bg-white/95 dark:bg-slate-800/95 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 shadow-md hover:bg-slate-50 dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white hover:border-slate-300 transition-all cursor-pointer focus-visible:outline-2 focus-visible:outline-sky-600"
        >
          <ArrowDown className="w-4 h-4" />
        </button>
      )}
    </div>
  );
});
