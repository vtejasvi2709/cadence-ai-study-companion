import { memo } from 'react';
import { Menu, Pause, Play, RotateCcw, Search } from 'lucide-react';
import type { PomodoroMode } from '../types/study';
import { usePomodoroSeconds } from '../hooks/usePomodoroTimer';

interface TopBarProps {
  mode: PomodoroMode;
  subscribeTick: (listener: () => void) => () => void;
  getSecondsSnapshot: () => number;
  isRunning: boolean;
  isSearchOpen: boolean;
  onToggleSearch: () => void;
  onStartTimer: () => void;
  onPauseTimer: () => void;
  onToggleMobilePanel: () => void;
  onClearSession: () => void;
}

function formatTime(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function TopBarClock({
  subscribeTick,
  getSecondsSnapshot,
}: {
  subscribeTick: (listener: () => void) => () => void;
  getSecondsSnapshot: () => number;
}) {
  const secondsLeft = usePomodoroSeconds(subscribeTick, getSecondsSnapshot);
  return <>{formatTime(secondsLeft)}</>;
}

export const TopBar = memo(function TopBar({
  mode,
  subscribeTick,
  getSecondsSnapshot,
  isRunning,
  isSearchOpen,
  onToggleSearch,
  onStartTimer,
  onPauseTimer,
  onToggleMobilePanel,
  onClearSession,
}: TopBarProps) {
  const modeLabel =
    mode === 'focus'
      ? 'Focus Session'
      : mode === 'shortBreak'
        ? 'Short Break'
        : 'Long Break';

  return (
    <header className="shrink-0 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800">
      <div className="h-14 px-3 sm:px-4 lg:px-6 flex items-center justify-between gap-2 sm:gap-3 min-w-0">
        {/* Left: Sidebar toggle + Cadence brand + Pomodoro Focus Session timer & Play/Pause */}
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={onToggleMobilePanel}
            aria-label="Toggle study timer and history panel"
            className="lg:hidden inline-flex items-center justify-center w-9 h-9 -ml-1 rounded-lg text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-sky-600"
          >
            <Menu className="w-5 h-5" />
          </button>

          <span className="text-base sm:text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0">
            Cadence
          </span>

          <span
            aria-hidden="true"
            className="h-4 w-px bg-slate-200 dark:bg-slate-700 shrink-0"
          />

          <div className="inline-flex items-center gap-1.5 sm:gap-2 px-2 sm:px-2.5 py-1 rounded-lg bg-slate-50 dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700/80 min-w-0">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                mode === 'focus' ? 'bg-sky-600' : 'bg-emerald-600'
              }`}
              aria-hidden="true"
            />
            <span className="hidden sm:inline text-xs font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap">
              {modeLabel}
            </span>
            <span className="font-mono tabular-nums text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
              <TopBarClock
                subscribeTick={subscribeTick}
                getSecondsSnapshot={getSecondsSnapshot}
              />
            </span>
            <button
              type="button"
              onClick={isRunning ? onPauseTimer : onStartTimer}
              aria-label={isRunning ? 'Pause timer' : 'Start timer'}
              title={isRunning ? 'Pause timer' : 'Start timer'}
              className={`inline-flex items-center justify-center w-6 h-6 rounded-md text-white transition-colors shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-sky-600 ${
                isRunning
                  ? 'bg-slate-900 dark:bg-indigo-600 hover:bg-slate-800 dark:hover:bg-indigo-500'
                  : mode === 'focus'
                    ? 'bg-sky-600 hover:bg-sky-700'
                    : 'bg-emerald-600 hover:bg-emerald-700'
              }`}
            >
              {isRunning ? (
                <Pause className="w-3 h-3 fill-current" />
              ) : (
                <Play className="w-3 h-3 fill-current ml-0.5" />
              )}
            </button>
          </div>
        </div>

        {/* Right: ONLY Search & Reset/New Chat icon buttons */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onToggleSearch}
            aria-label="Search chat messages"
            aria-expanded={isSearchOpen}
            title="Search chat messages"
            className={`inline-flex items-center justify-center w-9 h-9 border rounded-lg transition-colors shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-sky-600 ${
              isSearchOpen
                ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border-sky-300 dark:border-sky-700'
                : 'text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Search className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={onClearSession}
            aria-label="New chat"
            title="New chat / Reset session"
            className="inline-flex items-center justify-center w-9 h-9 text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white transition-colors shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-sky-600"
          >
            <RotateCcw className="w-4 h-4" />
          </button>
        </div>
      </div>
    </header>
  );
});
