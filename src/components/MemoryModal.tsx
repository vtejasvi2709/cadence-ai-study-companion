import { useState } from 'react';
import { Brain, Lock, ShieldCheck, Trash2, X } from 'lucide-react';
import type { MemoryCategory, MemoryEntry } from '../types/study';

interface MemoryModalProps {
  isOpen: boolean;
  memories: MemoryEntry[];
  isEncrypted: boolean;
  onClose: () => void;
  onDeleteMemory: (id: string) => void;
  onClearAllMemories: () => void;
}

const CATEGORY_LABELS: Record<MemoryCategory, string> = {
  topic: 'Study Topics',
  weak_area: 'Weak Areas',
  goal: 'Personal Goals',
  preference: 'Learning Preferences',
  context: 'Background & Context',
};

const CATEGORY_ORDER: MemoryCategory[] = [
  'goal',
  'topic',
  'weak_area',
  'preference',
  'context',
];

export function MemoryModal({
  isOpen,
  memories,
  isEncrypted,
  onClose,
  onDeleteMemory,
  onClearAllMemories,
}: MemoryModalProps) {
  const [confirmClear, setConfirmClear] = useState(false);

  if (!isOpen) return null;

  const grouped = CATEGORY_ORDER.map((category) => ({
    category,
    label: CATEGORY_LABELS[category],
    items: memories.filter((m) => m.category === category),
  })).filter((g) => g.items.length > 0);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="memory-modal-title"
    >
      <div className="w-full max-w-lg max-h-[85dvh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800 flex items-center justify-center shrink-0">
              <Brain className="w-4 h-4 text-sky-700 dark:text-sky-400" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2
                  id="memory-modal-title"
                  className="text-base font-semibold text-slate-900 dark:text-slate-100"
                >
                  Long-Term Memory
                </h2>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 rounded-md whitespace-nowrap">
                  <Lock className="w-3 h-3" />
                  <span>{isEncrypted ? 'Encrypted' : 'Protected'}</span>
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                Remembered across sessions in encrypted browser storage
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              setConfirmClear(false);
              onClose();
            }}
            aria-label="Close memory settings"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-800 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          <div className="flex items-start gap-2.5 p-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            <span>
              Your long-term memory and local chat history are encrypted client-side with{' '}
              <strong className="font-semibold text-slate-800 dark:text-slate-100">Web Crypto AES-GCM</strong> before
              saving to <code className="font-mono text-[11px]">localStorage</code>, so they cannot
              be read in plain text.
            </span>
          </div>

          {memories.length === 0 ? (
            <div className="py-8 text-center space-y-1.5">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-200">No saved memories yet</p>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto leading-relaxed">
                As you chat about topics you are learning, areas you find tricky, goals, or how
                you like things explained, Cadence automatically saves key details here.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {grouped.map((group) => (
                <div key={group.category} className="space-y-2">
                  <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    {group.label}
                  </h3>
                  <ul className="space-y-1.5">
                    {group.items.map((item) => (
                      <li
                        key={item.id}
                        className="flex items-start justify-between gap-3 px-3 py-2.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg"
                      >
                        <span className="text-xs text-slate-800 dark:text-slate-200 leading-relaxed break-words">
                          {item.content}
                        </span>
                        <button
                          type="button"
                          onClick={() => onDeleteMemory(item.id)}
                          aria-label={`Remove memory: ${item.content}`}
                          className="p-1 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 rounded transition-colors cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 flex items-center justify-between gap-3 shrink-0">
          {memories.length > 0 ? (
            confirmClear ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onClearAllMemories();
                    setConfirmClear(false);
                  }}
                  className="px-3 py-1.5 text-xs font-medium text-white bg-rose-600 rounded-lg hover:bg-rose-700 cursor-pointer"
                >
                  Confirm Clear All
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-rose-700 dark:text-rose-300 bg-white dark:bg-slate-800 border border-rose-200 dark:border-rose-800 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/60 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear All Memory</span>
              </button>
            )
          ) : (
            <span className="text-xs text-slate-400">
              {memories.length} items stored
            </span>
          )}

          <button
            type="button"
            onClick={() => {
              setConfirmClear(false);
              onClose();
            }}
            className="px-4 py-1.5 text-xs font-medium text-white bg-slate-900 dark:bg-indigo-600 rounded-lg hover:bg-slate-800 dark:hover:bg-indigo-500 cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
