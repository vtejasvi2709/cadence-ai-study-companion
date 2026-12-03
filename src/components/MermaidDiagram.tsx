import { memo, useCallback, useEffect, useId, useRef, useState } from 'react';
import type mermaidType from 'mermaid';
import {
  Check,
  Code2,
  Copy,
  Download,
  GitBranch,
  Maximize2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';

let mermaidInitialized = false;
let mermaidPromise: Promise<typeof mermaidType> | null = null;
let mermaidRenderSeq = 0;

function cleanupMermaidTempNodes(id: string): void {
  if (typeof document === 'undefined') return;
  document.getElementById(id)?.remove();
  document.getElementById(`d${id}`)?.remove();
}

async function getMermaid(): Promise<typeof mermaidType> {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid').then((mod) => {
      const instance = mod.default;
      if (!mermaidInitialized) {
        instance.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          logLevel: 'fatal',
          suppressErrorRendering: true,
          theme: 'neutral',
          fontFamily: 'DM Sans, ui-sans-serif, system-ui, sans-serif',
          flowchart: {
            useMaxWidth: true,
            htmlLabels: true,
            curve: 'basis',
          },
        });
        mermaidInitialized = true;
      }
      return instance;
    });
  }
  return mermaidPromise;
}

function detectDiagramLabel(chart: string): string {
  const firstLine = chart.trim().split('\n')[0]?.trim().toLowerCase() || '';
  if (firstLine.startsWith('sequencediagram')) return 'Sequence Diagram';
  if (firstLine.startsWith('statediagram')) return 'State Diagram';
  if (firstLine.startsWith('classdiagram')) return 'Class Diagram';
  if (firstLine.startsWith('erdiagram')) return 'ER Diagram';
  if (firstLine.startsWith('gantt')) return 'Timeline';
  if (firstLine.startsWith('mindmap')) return 'Mindmap';
  if (firstLine.startsWith('pie')) return 'Chart';
  return 'Interactive Flowchart';
}

function sanitizeMermaidFallback(chart: string): string {
  return chart
    .trim()
    .replace(/^```mermaid\s*/i, '')
    .replace(/```$/i, '')
    .replace(/(\b[A-Za-z0-9_]+)\[([^"\]]+)\]/g, (_m, id: string, label: string) => {
      const cleanLabel = label.replace(/"/g, "'");
      return `${id}["${cleanLabel}"]`;
    });
}

interface MermaidDiagramProps {
  chart: string;
}

export const MermaidDiagram = memo(function MermaidDiagram({ chart }: MermaidDiagramProps) {
  const reactId = useId();
  const safeId = `cadence_mermaid_${reactId.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  }>({ active: false, startX: 0, startY: 0, scrollLeft: 0, scrollTop: 0 });

  const [svg, setSvg] = useState<string | null>(null);
  const [renderFailed, setRenderFailed] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [showSource, setShowSource] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const trimmed = chart.trim();
    if (!trimmed) {
      setSvg(null);
      setRenderFailed(true);
      return;
    }

    const renderId = `${safeId}_${++mermaidRenderSeq}`;
    const retryId = `${renderId}_r`;

    (async () => {
      const mermaid = await getMermaid();
      if (cancelled) return;
      try {
        const result = await mermaid.render(renderId, trimmed);
        cleanupMermaidTempNodes(renderId);
        if (!cancelled) {
          setSvg(result.svg);
          setRenderFailed(false);
        }
      } catch {
        cleanupMermaidTempNodes(renderId);
        if (cancelled) return;

        try {
          const repaired = sanitizeMermaidFallback(trimmed);
          const retryResult = await mermaid.render(retryId, repaired);
          cleanupMermaidTempNodes(retryId);
          if (!cancelled) {
            setSvg(retryResult.svg);
            setRenderFailed(false);
          }
        } catch {
          cleanupMermaidTempNodes(retryId);
          if (!cancelled) {
            setSvg(null);
            setRenderFailed(true);
          }
        }
      }
    })();

    return () => {
      cancelled = true;
      cleanupMermaidTempNodes(renderId);
      cleanupMermaidTempNodes(retryId);
    };
  }, [chart, safeId]);

  useEffect(() => {
    if (!isExpanded) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsExpanded(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isExpanded]);

  const handleCopySource = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(chart);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  }, [chart]);

  const handleDownloadSvg = useCallback(() => {
    if (!svg) return;
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `cadence-flowchart-${Date.now()}.svg`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [svg]);

  const handleZoomIn = () => setZoom((z) => Math.min(2, Number((z + 0.2).toFixed(2))));
  const handleZoomOut = () => setZoom((z) => Math.max(0.6, Number((z - 0.2).toFixed(2))));
  const handleZoomReset = () => setZoom(1);

  const handleMouseDownPan = (e: React.MouseEvent<HTMLDivElement>) => {
    const vp = viewportRef.current;
    if (!vp) return;
    dragStateRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      scrollLeft: vp.scrollLeft,
      scrollTop: vp.scrollTop,
    };
  };

  const handleMouseMovePan = (e: React.MouseEvent<HTMLDivElement>) => {
    const vp = viewportRef.current;
    if (!vp || !dragStateRef.current.active) return;
    const dx = e.clientX - dragStateRef.current.startX;
    const dy = e.clientY - dragStateRef.current.startY;
    vp.scrollLeft = dragStateRef.current.scrollLeft - dx;
    vp.scrollTop = dragStateRef.current.scrollTop - dy;
  };

  const stopPan = () => {
    dragStateRef.current.active = false;
  };

  if (renderFailed) {
    return (
      <div className="my-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden">
        <div className="px-3 py-1.5 border-b border-slate-200 dark:border-slate-700 bg-slate-100/70 dark:bg-slate-800 flex items-center justify-between gap-2 text-[11px] font-medium text-slate-600 dark:text-slate-300">
          <div className="flex items-center gap-1.5">
            <GitBranch className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
            <span>Diagram Source</span>
          </div>
          <button
            type="button"
            onClick={() => void handleCopySource()}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded hover:bg-slate-200/70 dark:hover:bg-slate-700 cursor-pointer"
          >
            {copied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
        <pre className="!m-0 !rounded-none !border-0 text-xs overflow-x-auto">
          <code>{chart}</code>
        </pre>
      </div>
    );
  }

  const diagramTitle = detectDiagramLabel(chart);

  return (
    <>
      <div className="my-3 bg-white border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden">
        {/* Interactive Diagram Header */}
        <div className="px-3 py-1.5 border-b border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap">
            <GitBranch className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
            <span>{diagramTitle}</span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={handleZoomOut}
              disabled={zoom <= 0.6 || showSource}
              title="Zoom out"
              aria-label="Zoom out diagram"
              className="inline-flex items-center justify-center w-6 h-6 rounded text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleZoomReset}
              disabled={showSource}
              title="Reset zoom"
              className="px-1.5 h-6 rounded text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700 cursor-pointer"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={handleZoomIn}
              disabled={zoom >= 2 || showSource}
              title="Zoom in"
              aria-label="Zoom in diagram"
              className="inline-flex items-center justify-center w-6 h-6 rounded text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>

            <span aria-hidden="true" className="h-3.5 w-px bg-slate-300 dark:bg-slate-600 mx-0.5" />

            <button
              type="button"
              onClick={() => setShowSource((v) => !v)}
              aria-pressed={showSource}
              title={showSource ? 'Show rendered diagram' : 'Show Mermaid code'}
              aria-label={showSource ? 'Show rendered diagram' : 'Show Mermaid code'}
              className={`inline-flex items-center justify-center w-6 h-6 rounded transition-colors cursor-pointer ${
                showSource
                  ? 'bg-sky-100 text-sky-700 dark:bg-sky-900/60 dark:text-sky-300'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700'
              }`}
            >
              <Code2 className="w-3.5 h-3.5" />
            </button>

            {svg && (
              <button
                type="button"
                onClick={handleDownloadSvg}
                title="Download SVG"
                aria-label="Download diagram SVG"
                className="inline-flex items-center justify-center w-6 h-6 rounded text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
              </button>
            )}

            {svg && (
              <button
                type="button"
                onClick={() => setIsExpanded(true)}
                title="Expand diagram"
                aria-label="Expand diagram"
                className="inline-flex items-center justify-center w-6 h-6 rounded text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700 cursor-pointer"
              >
                <Maximize2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Interactive Diagram Stage or Source View */}
        {showSource ? (
          <div className="relative bg-slate-900 text-slate-100">
            <button
              type="button"
              onClick={() => void handleCopySource()}
              className="absolute top-2 right-2 inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium bg-slate-800 text-slate-200 border border-slate-700 rounded hover:bg-slate-700 cursor-pointer"
            >
              {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
            <pre className="!m-0 !rounded-none !border-0 text-xs overflow-x-auto p-3">
              <code>{chart}</code>
            </pre>
          </div>
        ) : (
          <div
            ref={viewportRef}
            onMouseDown={handleMouseDownPan}
            onMouseMove={handleMouseMovePan}
            onMouseUp={stopPan}
            onMouseLeave={stopPan}
            className="p-3 sm:p-4 overflow-auto min-h-[160px] max-h-[460px] flex bg-white cursor-grab active:cursor-grabbing"
          >
            {svg ? (
              <div
                className="mermaid-container m-auto origin-center transition-transform duration-150 ease-out"
                style={{ transform: `scale(${zoom})`, width: '100%' }}
                // Mermaid runs with securityLevel: 'strict' which sanitizes SVG output
                dangerouslySetInnerHTML={{ __html: svg }}
              />
            ) : (
              <div className="m-auto py-8 text-center text-xs text-slate-500 animate-pulse flex items-center gap-2 justify-center">
                <span className="w-2 h-2 rounded-full bg-sky-500 animate-ping shrink-0" />
                <span>Rendering flowchart...</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Fullscreen Interactive Modal */}
      {isExpanded && svg && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-950/70 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-label={diagramTitle}
        >
          <div className="w-full max-w-5xl max-h-[90dvh] flex flex-col bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-2xl overflow-hidden">
            <div className="shrink-0 px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                <GitBranch className="w-4 h-4 text-sky-600 dark:text-sky-400" />
                <span>{diagramTitle}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleZoomOut}
                  className="inline-flex items-center justify-center w-8 h-8 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  aria-label="Zoom out"
                >
                  <ZoomOut className="w-4 h-4" />
                </button>
                <span className="px-2 text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  onClick={handleZoomIn}
                  className="inline-flex items-center justify-center w-8 h-8 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  aria-label="Zoom in"
                >
                  <ZoomIn className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={handleDownloadSvg}
                  className="inline-flex items-center gap-1.5 px-3 h-8 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>SVG</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsExpanded(false)}
                  aria-label="Close expanded diagram"
                  className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 min-h-0 overflow-auto p-6 bg-white flex">
              <div
                className="mermaid-container m-auto origin-center transition-transform duration-150"
                style={{ transform: `scale(${zoom})`, width: '100%' }}
                dangerouslySetInnerHTML={{ __html: svg }}
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
});
