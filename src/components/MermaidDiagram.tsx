import { memo, useEffect, useId, useState } from 'react';
import type mermaidType from 'mermaid';
import { GitBranch } from 'lucide-react';

let mermaidInitialized = false;
let mermaidPromise: Promise<typeof mermaidType> | null = null;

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

interface MermaidDiagramProps {
  chart: string;
}

export const MermaidDiagram = memo(function MermaidDiagram({ chart }: MermaidDiagramProps) {
  const reactId = useId();
  const safeId = `cadence_mermaid_${reactId.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  const [svg, setSvg] = useState<string | null>(null);
  const [renderFailed, setRenderFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const trimmed = chart.trim();
    if (!trimmed) {
      setSvg(null);
      setRenderFailed(true);
      return;
    }

    (async () => {
      try {
        const mermaid = await getMermaid();
        const result = await mermaid.render(safeId, trimmed);
        if (!cancelled) {
          setSvg(result.svg);
          setRenderFailed(false);
        }
      } catch {
        // Remove any stray error node Mermaid may append to document.body
        const stray = document.getElementById(`d${safeId}`);
        if (stray) stray.remove();
        if (!cancelled) {
          setSvg(null);
          setRenderFailed(true);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [chart, safeId]);

  if (renderFailed) {
    return (
      <div className="my-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden">
        <div className="px-3 py-1.5 border-b border-slate-200 dark:border-slate-700 bg-slate-100/70 dark:bg-slate-800 flex items-center gap-1.5 text-[11px] font-medium text-slate-600 dark:text-slate-300">
          <GitBranch className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
          <span>Visual Diagram Source</span>
        </div>
        <pre className="!m-0 !rounded-none !border-0 text-xs overflow-x-auto">
          <code>{chart}</code>
        </pre>
      </div>
    );
  }

  return (
    <div className="my-3 bg-slate-50 dark:bg-slate-100 border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden">
      <div className="px-3 py-1.5 border-b border-slate-200/80 dark:border-slate-700 bg-white dark:bg-slate-800 flex items-center gap-1.5 text-[11px] font-medium text-slate-600 dark:text-slate-200">
        <GitBranch className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
        <span>Visual Flowchart</span>
      </div>
      <div className="p-3 sm:p-4 overflow-x-auto min-h-[160px] flex items-center justify-center">
        {svg ? (
          <div
            className="mermaid-container w-full transition-opacity duration-200 ease-out"
            // Mermaid runs with securityLevel: 'strict' which sanitizes SVG output
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        ) : (
          <div className="py-8 text-center text-xs text-slate-500 animate-pulse flex items-center gap-2 justify-center">
            <span className="w-2 h-2 rounded-full bg-sky-500 animate-ping shrink-0" />
            <span>Rendering flowchart...</span>
          </div>
        )}
      </div>
    </div>
  );
});
