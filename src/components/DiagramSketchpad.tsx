import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Circle,
  Eraser,
  Grid,
  Pencil,
  Send,
  Square,
  Trash2,
  Type as TypeIcon,
  Undo2,
  X,
} from 'lucide-react';
import type { AttachmentItem } from '../types/study';

type DrawTool = 'pen' | 'eraser' | 'rect' | 'circle' | 'arrow' | 'text';

interface DiagramSketchpadProps {
  isOpen: boolean;
  isSending: boolean;
  onClose: () => void;
  onSubmitDiagram: (prompt: string, attachment: AttachmentItem) => Promise<void>;
}

const CANVAS_WIDTH = 960;
const CANVAS_HEIGHT = 580;
const PROBE_WIDTH = 96;
const PROBE_HEIGHT = 58;
const MAX_UNDO_STEPS = 20;

const PEN_COLORS = [
  { name: 'Slate Ink', hex: '#0f172a' },
  { name: 'Cobalt Blue', hex: '#0284c7' },
  { name: 'Emerald', hex: '#059669' },
  { name: 'Crimson', hex: '#dc2626' },
  { name: 'Amber', hex: '#d97706' },
  { name: 'Violet', hex: '#7c3aed' },
];

const STROKE_WIDTHS = [
  { label: 'Fine', value: 2.5 },
  { label: 'Medium', value: 4.5 },
  { label: 'Thick', value: 8 },
];

function captureCanvasSnapshot(source: HTMLCanvasElement): HTMLCanvasElement {
  const snap = document.createElement('canvas');
  snap.width = CANVAS_WIDTH;
  snap.height = CANVAS_HEIGHT;
  const sCtx = snap.getContext('2d');
  if (sCtx) {
    sCtx.drawImage(source, 0, 0);
  }
  return snap;
}

function drawArrowOnContext(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  strokeWidth: number
): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const length = Math.hypot(dx, dy);
  if (length < 2) return;

  const angle = Math.atan2(dy, dx);
  const headLength = Math.max(12, strokeWidth * 3.5);

  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(
    x2 - headLength * Math.cos(angle - Math.PI / 7),
    y2 - headLength * Math.sin(angle - Math.PI / 7)
  );
  ctx.lineTo(
    x2 - headLength * Math.cos(angle + Math.PI / 7),
    y2 - headLength * Math.sin(angle + Math.PI / 7)
  );
  ctx.closePath();
  ctx.fill();
}

export function DiagramSketchpad({
  isOpen,
  isSending,
  onClose,
  onSubmitDiagram,
}: DiagramSketchpadProps) {
  const drawCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawCtxRef = useRef<CanvasRenderingContext2D | null>(null);
  const previewCtxRef = useRef<CanvasRenderingContext2D | null>(null);
  const probeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const probeCtxRef = useRef<CanvasRenderingContext2D | null>(null);
  const undoStackRef = useRef<HTMLCanvasElement[]>([]);
  const isDrawingRef = useRef(false);
  const hasInkRef = useRef(false);
  const activeRectRef = useRef<DOMRect | null>(null);
  const startPointRef = useRef<{ x: number; y: number } | null>(null);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);
  const textInputRef = useRef<HTMLInputElement | null>(null);

  const [tool, setTool] = useState<DrawTool>('pen');
  const [color, setColor] = useState('#0f172a');
  const [strokeWidth, setStrokeWidth] = useState(4.5);
  const [showGrid, setShowGrid] = useState(true);
  const [canUndo, setCanUndo] = useState(false);
  const [hasContent, setHasContent] = useState(false);
  const [promptText, setPromptText] = useState('');
  const [boardError, setBoardError] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);

  const [pendingLabel, setPendingLabel] = useState<{
    canvasX: number;
    canvasY: number;
    leftPct: number;
    topPct: number;
  } | null>(null);
  const [labelValue, setLabelValue] = useState('');

  const getDrawCtx = useCallback((): CanvasRenderingContext2D | null => {
    const canvas = drawCanvasRef.current;
    if (!canvas) return null;
    if (!drawCtxRef.current || drawCtxRef.current.canvas !== canvas) {
      drawCtxRef.current = canvas.getContext('2d');
    }
    return drawCtxRef.current;
  }, []);

  const getPreviewCtx = useCallback((): CanvasRenderingContext2D | null => {
    const canvas = previewCanvasRef.current;
    if (!canvas) return null;
    if (!previewCtxRef.current || previewCtxRef.current.canvas !== canvas) {
      previewCtxRef.current = canvas.getContext('2d');
    }
    return previewCtxRef.current;
  }, []);

  const markHasInk = useCallback((next: boolean) => {
    if (hasInkRef.current !== next) {
      hasInkRef.current = next;
      setHasContent(next);
    }
  }, []);

  const pushUndoSnapshot = useCallback(() => {
    const canvas = drawCanvasRef.current;
    if (!canvas) return;
    const snapshot = captureCanvasSnapshot(canvas);
    const next = [...undoStackRef.current, snapshot];
    if (next.length > MAX_UNDO_STEPS) {
      next.shift();
    }
    undoStackRef.current = next;
    setCanUndo(next.length > 0);
  }, []);

  const clearPreview = useCallback(() => {
    const ctx = getPreviewCtx();
    ctx?.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
  }, [getPreviewCtx]);

  const checkHasInk = useCallback((): boolean => {
    const canvas = drawCanvasRef.current;
    if (!canvas) return false;
    if (!probeCanvasRef.current) {
      const probe = document.createElement('canvas');
      probe.width = PROBE_WIDTH;
      probe.height = PROBE_HEIGHT;
      probeCanvasRef.current = probe;
      probeCtxRef.current = probe.getContext('2d', { willReadFrequently: true });
    }
    const pCtx = probeCtxRef.current;
    if (!pCtx) return hasInkRef.current;
    pCtx.clearRect(0, 0, PROBE_WIDTH, PROBE_HEIGHT);
    pCtx.drawImage(canvas, 0, 0, PROBE_WIDTH, PROBE_HEIGHT);
    const data = pCtx.getImageData(0, 0, PROBE_WIDTH, PROBE_HEIGHT).data;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] > 0) return true;
    }
    return false;
  }, []);

  const handleUndo = useCallback(() => {
    if (undoStackRef.current.length === 0) return;
    const ctx = getDrawCtx();
    if (!ctx) return;
    const prev = undoStackRef.current.pop();
    if (prev) {
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      ctx.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
      ctx.drawImage(prev, 0, 0);
      ctx.restore();
    }
    setCanUndo(undoStackRef.current.length > 0);
    markHasInk(checkHasInk());
    setBoardError(null);
  }, [checkHasInk, getDrawCtx, markHasInk]);

  const handleClearCanvas = useCallback(() => {
    const ctx = getDrawCtx();
    if (!ctx) return;
    if (hasInkRef.current || checkHasInk()) {
      pushUndoSnapshot();
    }
    ctx.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
    clearPreview();
    setPendingLabel(null);
    setLabelValue('');
    markHasInk(false);
    setBoardError(null);
  }, [checkHasInk, clearPreview, getDrawCtx, markHasInk, pushUndoSnapshot]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pendingLabel) {
          setPendingLabel(null);
          setLabelValue('');
        } else {
          onClose();
        }
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !pendingLabel) {
        e.preventDefault();
        handleUndo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, pendingLabel, onClose, handleUndo]);

  useEffect(() => {
    if (pendingLabel) {
      const id = window.setTimeout(() => textInputRef.current?.focus(), 0);
      return () => window.clearTimeout(id);
    }
    return undefined;
  }, [pendingLabel]);

  const commitTextLabel = useCallback(() => {
    if (!pendingLabel) return;
    const trimmed = labelValue.trim();
    if (trimmed) {
      const ctx = getDrawCtx();
      if (ctx) {
        pushUndoSnapshot();
        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle = color;
        const fontSize = Math.max(18, Math.round(strokeWidth * 3 + 10));
        ctx.font = `600 ${fontSize}px "DM Sans", ui-sans-serif, system-ui, sans-serif`;
        ctx.textBaseline = 'middle';
        ctx.fillText(trimmed, pendingLabel.canvasX, pendingLabel.canvasY);
        ctx.restore();
        markHasInk(true);
        setBoardError(null);
      }
    }
    setPendingLabel(null);
    setLabelValue('');
  }, [pendingLabel, labelValue, color, strokeWidth, getDrawCtx, markHasInk, pushUndoSnapshot]);

  const mapClientToCanvas = (clientX: number, clientY: number, rect: DOMRect) => {
    const safeW = rect.width || 1;
    const safeH = rect.height || 1;
    const normX = Math.max(0, Math.min(1, (clientX - rect.left) / safeW));
    const normY = Math.max(0, Math.min(1, (clientY - rect.top) / safeH));
    return {
      x: normX * CANVAS_WIDTH,
      y: normY * CANVAS_HEIGHT,
      leftPct: normX * 100,
      topPct: normY * 100,
    };
  };

  const getCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect =
      activeRectRef.current ||
      (previewCanvasRef.current || drawCanvasRef.current)?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0, leftPct: 0, topPct: 0 };
    return mapClientToCanvas(e.clientX, e.clientY, rect);
  };

  const renderShapeOnContext = (
    ctx: CanvasRenderingContext2D,
    activeTool: DrawTool,
    x1: number,
    y1: number,
    x2: number,
    y2: number
  ) => {
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = strokeWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (activeTool === 'rect') {
      const left = Math.min(x1, x2);
      const top = Math.min(y1, y2);
      const width = Math.abs(x2 - x1);
      const height = Math.abs(y2 - y1);
      ctx.strokeRect(left, top, width, height);
    } else if (activeTool === 'circle') {
      const cx = (x1 + x2) / 2;
      const cy = (y1 + y2) / 2;
      const rx = Math.abs(x2 - x1) / 2;
      const ry = Math.abs(y2 - y1) / 2;
      ctx.beginPath();
      ctx.ellipse(cx, cy, Math.max(1, rx), Math.max(1, ry), 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (activeTool === 'arrow') {
      drawArrowOnContext(ctx, x1, y1, x2, y2, strokeWidth);
    }

    ctx.restore();
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    setBoardError(null);

    if (pendingLabel) {
      commitTextLabel();
    }

    const stageCanvas = previewCanvasRef.current || drawCanvasRef.current;
    const rect = stageCanvas ? stageCanvas.getBoundingClientRect() : null;
    activeRectRef.current = rect;
    const pt = rect
      ? mapClientToCanvas(e.clientX, e.clientY, rect)
      : { x: 0, y: 0, leftPct: 0, topPct: 0 };

    if (tool === 'text') {
      activeRectRef.current = null;
      setPendingLabel({
        canvasX: Math.min(CANVAS_WIDTH - 120, Math.max(16, pt.x)),
        canvasY: Math.min(CANVAS_HEIGHT - 24, Math.max(24, pt.y)),
        leftPct: Math.min(78, Math.max(4, pt.leftPct)),
        topPct: Math.min(86, Math.max(6, pt.topPct)),
      });
      setLabelValue('');
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    pushUndoSnapshot();
    isDrawingRef.current = true;
    startPointRef.current = { x: pt.x, y: pt.y };
    lastPointRef.current = { x: pt.x, y: pt.y };

    if (tool === 'pen' || tool === 'eraser') {
      const ctx = getDrawCtx();
      if (!ctx) return;
      ctx.globalCompositeOperation = tool === 'eraser' ? 'destination-out' : 'source-over';
      ctx.fillStyle = tool === 'eraser' ? 'rgba(0,0,0,1)' : color;
      ctx.strokeStyle = tool === 'eraser' ? 'rgba(0,0,0,1)' : color;
      ctx.lineWidth = tool === 'eraser' ? Math.max(18, strokeWidth * 4.5) : strokeWidth;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const radius = tool === 'eraser' ? Math.max(10, strokeWidth * 2.4) : strokeWidth / 2;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, radius, 0, Math.PI * 2);
      ctx.fill();
      if (tool === 'pen') markHasInk(true);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current) return;

    if (tool === 'pen' || tool === 'eraser') {
      const ctx = getDrawCtx();
      const prev = lastPointRef.current;
      const rect = activeRectRef.current;
      if (!ctx || !prev || !rect) return;

      const coalesced =
        typeof e.nativeEvent.getCoalescedEvents === 'function'
          ? e.nativeEvent.getCoalescedEvents()
          : null;
      const events = coalesced && coalesced.length > 0 ? coalesced : [e.nativeEvent];

      ctx.beginPath();
      ctx.moveTo(prev.x, prev.y);
      let nextX = prev.x;
      let nextY = prev.y;
      for (let i = 0; i < events.length; i++) {
        const pt = mapClientToCanvas(events[i].clientX, events[i].clientY, rect);
        ctx.lineTo(pt.x, pt.y);
        nextX = pt.x;
        nextY = pt.y;
      }
      ctx.stroke();

      lastPointRef.current = { x: nextX, y: nextY };
    } else if (startPointRef.current) {
      const pt = getCanvasPoint(e);
      const pCtx = getPreviewCtx();
      if (!pCtx) return;
      pCtx.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
      renderShapeOnContext(
        pCtx,
        tool,
        startPointRef.current.x,
        startPointRef.current.y,
        pt.x,
        pt.y
      );
    }
  };

  const finishStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore pointer capture errors
    }

    if (tool === 'pen' || tool === 'eraser') {
      const ctx = getDrawCtx();
      if (ctx) {
        ctx.globalCompositeOperation = 'source-over';
      }
      if (tool === 'eraser') {
        markHasInk(checkHasInk());
      } else {
        markHasInk(true);
      }
    } else if ((tool === 'rect' || tool === 'circle' || tool === 'arrow') && startPointRef.current) {
      const pt = getCanvasPoint(e);
      const ctx = getDrawCtx();
      clearPreview();
      if (ctx) {
        const dist = Math.hypot(pt.x - startPointRef.current.x, pt.y - startPointRef.current.y);
        if (dist >= 4) {
          renderShapeOnContext(
            ctx,
            tool,
            startPointRef.current.x,
            startPointRef.current.y,
            pt.x,
            pt.y
          );
          markHasInk(true);
        } else {
          undoStackRef.current.pop();
          setCanUndo(undoStackRef.current.length > 0);
        }
      }
    }

    activeRectRef.current = null;
    startPointRef.current = null;
    lastPointRef.current = null;
  };

  const handleAskCadenceAboutDiagram = async () => {
    if (isExporting || isSending) return;
    if (pendingLabel && labelValue.trim()) {
      commitTextLabel();
    }

    const drawCanvas = drawCanvasRef.current;
    if (!drawCanvas || !checkHasInk()) {
      markHasInk(false);
      setBoardError('Draw a concept, equation, or label on the board before sending.');
      return;
    }

    setIsExporting(true);
    setBoardError(null);
    try {
      const exportCanvas = document.createElement('canvas');
      exportCanvas.width = CANVAS_WIDTH;
      exportCanvas.height = CANVAS_HEIGHT;
      const exportCtx = exportCanvas.getContext('2d');
      if (!exportCtx) {
        throw new Error('Could not prepare diagram image.');
      }

      exportCtx.fillStyle = '#ffffff';
      exportCtx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
      exportCtx.drawImage(drawCanvas, 0, 0);

      const blob = await new Promise<Blob | null>((resolve) =>
        exportCanvas.toBlob(resolve, 'image/png')
      );
      if (!blob) {
        throw new Error('Could not export diagram PNG.');
      }

      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = typeof reader.result === 'string' ? reader.result : '';
          const commaIdx = result.indexOf(',');
          resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
        };
        reader.onerror = () => reject(new Error('Could not read exported diagram.'));
        reader.readAsDataURL(blob);
      });

      const previewUrl = URL.createObjectURL(blob);
      const attachment: AttachmentItem = {
        id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        name: `concept-diagram-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}.png`,
        mimeType: 'image/png',
        size: blob.size,
        kind: 'image',
        base64Data,
        previewUrl,
      };

      const finalPrompt =
        promptText.trim() ||
        'Please review my concept diagram, explain what it illustrates, or give me step-by-step feedback and corrections.';

      setPromptText('');
      onClose();
      await onSubmitDiagram(finalPrompt, attachment);
    } catch (err) {
      setBoardError(
        err instanceof Error ? err.message : 'Unable to send diagram. Please try again.'
      );
    } finally {
      setIsExporting(false);
    }
  };

  if (!isOpen) return null;

  const toolButtons: Array<{
    id: DrawTool;
    label: string;
    icon: typeof Pencil;
  }> = [
    { id: 'pen', label: 'Pen', icon: Pencil },
    { id: 'eraser', label: 'Eraser', icon: Eraser },
    { id: 'rect', label: 'Box', icon: Square },
    { id: 'circle', label: 'Circle', icon: Circle },
    { id: 'arrow', label: 'Arrow', icon: ArrowRight },
    { id: 'text', label: 'Text', icon: TypeIcon },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/70"
      role="dialog"
      aria-modal="true"
      aria-label="Concept Diagram Sketchpad"
    >
      <div className="w-full max-w-4xl max-h-[94dvh] flex flex-col bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="shrink-0 flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
          <div className="min-w-0">
            <h2 className="text-sm sm:text-base font-semibold text-slate-900 dark:text-slate-100 truncate">
              Concept Diagram &amp; Sketchpad
            </h2>
            <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 truncate">
              Sketch a circuit, math proof, flowchart, or concept map and send it to Cadence for feedback.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sketchpad"
            className="inline-flex items-center justify-center w-9 h-9 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Drawing Toolbar */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2.5 bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-800">
          {/* Shape & Pen Tools */}
          <div className="flex items-center gap-1 flex-wrap">
            {toolButtons.map((item) => {
              const Icon = item.icon;
              const active = tool === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    if (pendingLabel && item.id !== 'text') commitTextLabel();
                    setTool(item.id);
                  }}
                  aria-pressed={active}
                  title={item.label}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-slate-900 dark:bg-indigo-600 text-white border-slate-900 dark:border-indigo-500'
                      : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{item.label}</span>
                </button>
              );
            })}
          </div>

          {/* Colors, Stroke Width & Actions */}
          <div className="flex items-center gap-2 sm:gap-3 flex-wrap">
            {/* Pen Colors */}
            <div className="flex items-center gap-1" role="radiogroup" aria-label="Pen color">
              {PEN_COLORS.map((c) => {
                const isSelected = color === c.hex && tool !== 'eraser';
                return (
                  <button
                    key={c.hex}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    aria-label={c.name}
                    title={c.name}
                    onClick={() => {
                      setColor(c.hex);
                      if (tool === 'eraser') setTool('pen');
                    }}
                    className={`w-6 h-6 rounded-full border-2 transition-transform cursor-pointer shrink-0 ${
                      isSelected
                        ? 'scale-110 border-slate-900 dark:border-white ring-2 ring-sky-500/40'
                        : 'border-white dark:border-slate-700 hover:scale-105'
                    }`}
                    style={{ backgroundColor: c.hex }}
                  />
                );
              })}
            </div>

            {/* Stroke Width */}
            <div className="flex items-center gap-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg p-0.5">
              {STROKE_WIDTHS.map((w) => {
                const active = strokeWidth === w.value;
                return (
                  <button
                    key={w.label}
                    type="button"
                    onClick={() => setStrokeWidth(w.value)}
                    title={`${w.label} stroke`}
                    aria-label={`${w.label} stroke`}
                    className={`px-2 py-1 text-[11px] font-medium rounded-md transition-colors cursor-pointer ${
                      active
                        ? 'bg-slate-900 dark:bg-indigo-600 text-white'
                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {w.label}
                  </button>
                );
              })}
            </div>

            {/* Grid, Undo, Clear */}
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setShowGrid((g) => !g)}
                aria-pressed={showGrid}
                title="Toggle dot grid"
                aria-label="Toggle dot grid"
                className={`inline-flex items-center justify-center w-8 h-8 rounded-lg border transition-colors cursor-pointer ${
                  showGrid
                    ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800'
                    : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                }`}
              >
                <Grid className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                disabled={!canUndo}
                onClick={handleUndo}
                title="Undo (Ctrl+Z)"
                aria-label="Undo last action"
                className="inline-flex items-center justify-center w-8 h-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                <Undo2 className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                onClick={handleClearCanvas}
                title="Clear canvas"
                aria-label="Clear canvas"
                className="inline-flex items-center gap-1 px-2.5 h-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-medium text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 cursor-pointer whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Clear</span>
              </button>
            </div>
          </div>
        </div>

        {/* Responsive Canvas Stage */}
        <div className="flex-1 min-h-0 overflow-auto p-2.5 sm:p-4 bg-slate-100 dark:bg-slate-950 flex">
          <div
            className="relative m-auto w-full max-w-[880px] aspect-[960/580] bg-white rounded-xl border border-slate-300 dark:border-slate-700 shadow-xs overflow-hidden select-none"
            style={
              showGrid
                ? {
                    backgroundImage: 'radial-gradient(#cbd5e1 1.15px, transparent 1.15px)',
                    backgroundSize: '20px 20px',
                  }
                : undefined
            }
          >
            <canvas
              ref={drawCanvasRef}
              width={CANVAS_WIDTH}
              height={CANVAS_HEIGHT}
              className="absolute inset-0 w-full h-full block pointer-events-none"
            />
            <canvas
              ref={previewCanvasRef}
              width={CANVAS_WIDTH}
              height={CANVAS_HEIGHT}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={finishStroke}
              onPointerCancel={finishStroke}
              className={`absolute inset-0 w-full h-full block touch-none ${
                tool === 'text'
                  ? 'cursor-text'
                  : tool === 'eraser'
                    ? 'cursor-cell'
                    : 'cursor-crosshair'
              }`}
            />

            {!hasContent && !pendingLabel && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4">
                <span className="text-xs sm:text-sm text-slate-400 text-center">
                  {tool === 'text'
                    ? 'Tap anywhere on the board to place a text label.'
                    : 'Draw with your mouse, finger, or stylus. Tap Text to add labels.'}
                </span>
              </div>
            )}

            {pendingLabel && (
              <div
                className="absolute z-10 flex items-center gap-1 bg-white border border-sky-400 rounded-lg shadow-md p-1"
                style={{
                  left: `${pendingLabel.leftPct}%`,
                  top: `${pendingLabel.topPct}%`,
                  transform: 'translateY(-50%)',
                }}
              >
                <input
                  ref={textInputRef}
                  type="text"
                  value={labelValue}
                  onChange={(e) => setLabelValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitTextLabel();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      setPendingLabel(null);
                      setLabelValue('');
                    }
                  }}
                  placeholder="Type label..."
                  className="w-32 sm:w-44 px-2 py-1 text-xs text-slate-900 bg-transparent focus:outline-none"
                />
                <button
                  type="button"
                  onClick={commitTextLabel}
                  className="px-2 py-1 text-[11px] font-medium text-white bg-sky-600 rounded hover:bg-sky-700 cursor-pointer"
                >
                  Add
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Footer Prompt & Send Action */}
        <div className="shrink-0 px-3 sm:px-4 py-3 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2">
          {boardError && (
            <p className="text-xs text-rose-700 dark:text-rose-400">{boardError}</p>
          )}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <input
              type="text"
              value={promptText}
              onChange={(e) => setPromptText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleAskCadenceAboutDiagram();
                }
              }}
              placeholder="Optional note: e.g., Grade my solution, or explain how this works..."
              className="flex-1 min-w-0 px-3 py-2 text-xs sm:text-sm text-slate-900 dark:text-slate-100 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:border-sky-600 placeholder:text-slate-400"
            />
            <button
              type="button"
              disabled={isExporting || isSending}
              onClick={() => void handleAskCadenceAboutDiagram()}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs sm:text-sm font-medium text-white bg-sky-600 hover:bg-sky-700 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{isExporting ? 'Preparing...' : 'Ask Cadence About Diagram'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
