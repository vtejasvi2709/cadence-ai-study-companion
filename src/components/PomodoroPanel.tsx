import { memo, useEffect, useState } from 'react';
import {
  BatteryLow,
  BellRing,
  Brain,
  Check,
  CheckCircle2,
  Lock,
  LogIn,
  Moon,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Save,
  SlidersHorizontal,
  SkipForward,
  Smile,
  Sun,
  Trash2,
  User as UserIcon,
  X,
  Zap,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  ENERGY_LEVELS,
  TUTOR_PERSONALITIES,
  type EnergyLevel,
  type PomodoroMode,
  type StudySession,
  type ThemeMode,
  type TimerSettings,
  type TutorPersonality,
  type VoiceGender,
} from '../types/study';
import { usePomodoroSeconds } from '../hooks/usePomodoroTimer';

interface PomodoroPanelProps {
  mode: PomodoroMode;
  subscribeTick: (listener: () => void) => () => void;
  getSecondsSnapshot: () => number;
  totalSeconds: number;
  isRunning: boolean;
  completedPomodoros: number;
  settings: TimerSettings;
  sessions: StudySession[];
  activeSessionId: string;
  isAuthenticated: boolean;
  isOpenMobile: boolean;
  personality: TutorPersonality;
  savedPersonality: TutorPersonality;
  voiceGender: VoiceGender;
  savedVoiceGender: VoiceGender;
  theme: ThemeMode;
  onThemeChange: (theme: ThemeMode) => void;
  inactivityMinutes: number;
  onInactivityMinutesChange: (minutes: number) => void;
  onPersonalityChange: (personality: TutorPersonality) => void;
  onVoiceGenderChange: (gender: VoiceGender) => void;
  onSaveTutorPreferences: () => void;
  onCloseMobile: () => void;
  onStart: () => void;
  onPause: () => void;
  onReset: () => void;
  onSkipPhase: () => void;
  onSwitchMode: (mode: PomodoroMode) => void;
  onToggleDemoMode: () => void;
  onUpdateDurations: (focus: number, shortBreak: number, longBreak: number) => void;
  onNewSession: () => void;
  onSelectSession: (sessionId: string) => void;
  onDeleteSession: (sessionId: string) => void;
  energyLevel: EnergyLevel;
  onEnergyChange: (level: EnergyLevel) => void;
  memoryCount: number;
  isEncrypted: boolean;
  onOpenMemory: () => void;
  user: User | null;
  onOpenProfile: () => void;
  onOpenAuth: () => void;
}

const INACTIVITY_OPTIONS = [
  { value: 1, label: '1m' },
  { value: 2, label: '2m' },
  { value: 3, label: '3m' },
  { value: 5, label: '5m' },
  { value: 0, label: 'Off' },
];

function formatClock(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function EnergyIcon({ level }: { level: EnergyLevel }) {
  if (level === 'energized') return <Zap className="w-3.5 h-3.5 text-amber-500 shrink-0" />;
  if (level === 'tired') return <BatteryLow className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />;
  return <Smile className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />;
}

const PomodoroRingClock = memo(function PomodoroRingClock({
  subscribeTick,
  getSecondsSnapshot,
  totalSeconds,
  strokeColor,
  modeHeading,
}: {
  subscribeTick: (listener: () => void) => () => void;
  getSecondsSnapshot: () => number;
  totalSeconds: number;
  strokeColor: string;
  modeHeading: string;
}) {
  const secondsLeft = usePomodoroSeconds(subscribeTick, getSecondsSnapshot);
  const progressRatio = totalSeconds > 0 ? Math.max(0, Math.min(1, secondsLeft / totalSeconds)) : 0;
  const radius = 58;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference * (1 - progressRatio);

  return (
    <div className="flex flex-col items-center py-1">
      <div className="relative w-36 h-36 flex items-center justify-center">
        <svg className="w-36 h-36 -rotate-90" viewBox="0 0 136 136" aria-hidden="true">
          <circle
            cx="68"
            cy="68"
            r={radius}
            fill="none"
            stroke="#e2e8f0"
            className="dark:stroke-slate-700"
            strokeWidth="7"
          />
          <circle
            cx="68"
            cy="68"
            r={radius}
            fill="none"
            stroke={strokeColor}
            strokeWidth="7"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={strokeDashoffset}
            className="transition-[stroke-dashoffset] duration-200 ease-linear"
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-3xl font-mono font-semibold tracking-tight text-slate-900 dark:text-slate-100 tabular-nums">
            {formatClock(secondsLeft)}
          </span>
          <span className="text-xs font-medium text-slate-500 dark:text-slate-400 mt-0.5">
            {modeHeading}
          </span>
        </div>
      </div>
    </div>
  );
});

export const PomodoroPanel = memo(function PomodoroPanel({
  mode,
  subscribeTick,
  getSecondsSnapshot,
  totalSeconds,
  isRunning,
  completedPomodoros,
  settings,
  sessions,
  activeSessionId,
  isAuthenticated,
  isOpenMobile,
  personality,
  savedPersonality,
  voiceGender,
  savedVoiceGender,
  theme,
  onThemeChange,
  inactivityMinutes,
  onInactivityMinutesChange,
  onPersonalityChange,
  onVoiceGenderChange,
  onSaveTutorPreferences,
  onCloseMobile,
  onStart,
  onPause,
  onReset,
  onSkipPhase,
  onSwitchMode,
  onToggleDemoMode,
  onUpdateDurations,
  onNewSession,
  onSelectSession,
  onDeleteSession,
  energyLevel,
  onEnergyChange,
  memoryCount,
  isEncrypted,
  onOpenMemory,
  user,
  onOpenProfile,
  onOpenAuth,
}: PomodoroPanelProps) {
  const [showCustomize, setShowCustomize] = useState(false);
  const [focusInput, setFocusInput] = useState(String(settings.focusMinutes));
  const [shortInput, setShortInput] = useState(String(settings.shortBreakMinutes));
  const [longInput, setLongInput] = useState(String(settings.longBreakMinutes));
  const [justSavedPrefs, setJustSavedPrefs] = useState(false);
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)').matches : true
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mql = window.matchMedia('(min-width: 1024px)');
    const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    setIsDesktop(mql.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  const hasUnsavedTutorPrefs =
    personality !== savedPersonality || voiceGender !== savedVoiceGender;

  useEffect(() => {
    if (!justSavedPrefs) return;
    const id = window.setTimeout(() => setJustSavedPrefs(false), 2000);
    return () => window.clearTimeout(id);
  }, [justSavedPrefs]);

  const handleSavePrefsClick = () => {
    onSaveTutorPreferences();
    setJustSavedPrefs(true);
  };

  const isFocus = mode === 'focus';
  const strokeColor = isFocus ? '#0284c7' : '#059669';
  const modeHeading =
    mode === 'focus'
      ? 'Focus Block'
      : mode === 'shortBreak'
        ? 'Short Break'
        : 'Long Break';

  const handleSaveDurations = (e: React.FormEvent) => {
    e.preventDefault();
    const f = parseInt(focusInput, 10) || 25;
    const s = parseInt(shortInput, 10) || 5;
    const l = parseInt(longInput, 10) || 15;
    onUpdateDurations(f, s, l);
    setShowCustomize(false);
  };

  const panelBody = (
    <div className="flex flex-col h-full bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 overflow-hidden">
      {/* Mobile Drawer Close Header */}
      <div className="lg:hidden shrink-0 flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-slate-800">
        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">Study Timer & Sessions</span>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close panel"
          className="inline-flex items-center justify-center w-9 h-9 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Scrollable Upper Sections + Study History */}
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain pb-4">

      {/* Timer Section */}
      <div className="p-5 border-b border-slate-200 dark:border-slate-800 space-y-5">
        <div
          role="tablist"
          aria-label="Pomodoro phase selector"
          className="grid grid-cols-3 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'focus'}
            onClick={() => onSwitchMode('focus')}
            className={`py-1.5 px-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              mode === 'focus'
                ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            Focus
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'shortBreak'}
            onClick={() => onSwitchMode('shortBreak')}
            className={`py-1.5 px-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              mode === 'shortBreak'
                ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            Short Break
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'longBreak'}
            onClick={() => onSwitchMode('longBreak')}
            className={`py-1.5 px-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              mode === 'longBreak'
                ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            Long Break
          </button>
        </div>

        {/* Countdown Ring & Clock */}
        <PomodoroRingClock
          subscribeTick={subscribeTick}
          getSecondsSnapshot={getSecondsSnapshot}
          totalSeconds={totalSeconds}
          strokeColor={strokeColor}
          modeHeading={modeHeading}
        />

        {/* Start / Pause / Reset / Skip Controls */}
        <div className="flex items-center justify-center gap-2">
          {isRunning ? (
            <button
              type="button"
              onClick={onPause}
              className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-slate-900 dark:bg-indigo-600 rounded-lg hover:bg-slate-800 dark:hover:bg-indigo-500 transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-2 focus-visible:outline-sky-600"
            >
              <Pause className="w-4 h-4" />
              <span>Pause</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onStart}
              className={`flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white rounded-lg transition-colors whitespace-nowrap cursor-pointer focus-visible:outline-2 focus-visible:outline-sky-600 ${
                isFocus
                  ? 'bg-sky-600 hover:bg-sky-700'
                  : 'bg-emerald-600 hover:bg-emerald-700'
              }`}
            >
              <Play className="w-4 h-4" />
              <span>Start</span>
            </button>
          )}

          <button
            type="button"
            onClick={onReset}
            title="Reset timer"
            aria-label="Reset timer"
            className="inline-flex items-center justify-center w-10 h-10 text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-slate-100 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-sky-600"
          >
            <RotateCcw className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={onSkipPhase}
            title="Finish current phase now"
            aria-label="Finish current phase now"
            className="inline-flex items-center justify-center w-10 h-10 text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-slate-100 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-sky-600"
          >
            <SkipForward className="w-4 h-4" />
          </button>
        </div>

        {/* Completed Sessions & Customize Row */}
        <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400 pt-1">
          <div className="flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span>Completed:</span>
            <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
              {completedPomodoros}
            </span>
          </div>

          <button
            type="button"
            onClick={() => {
              setFocusInput(String(settings.focusMinutes));
              setShortInput(String(settings.shortBreakMinutes));
              setLongInput(String(settings.longBreakMinutes));
              setShowCustomize((v) => !v);
            }}
            className="inline-flex items-center gap-1 font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 transition-colors cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>Durations</span>
          </button>
        </div>

        {/* Quick Demo Mode Toggle */}
        <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="pr-3">
            <div className="text-xs font-medium text-slate-800 dark:text-slate-200">Quick Demo Mode (10 sec)</div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              10s focus / 5s break for live demos
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.demoMode}
            aria-label="Toggle Quick Demo Mode (10 sec)"
            onClick={onToggleDemoMode}
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus-visible:outline-2 focus-visible:outline-sky-600 ${
              settings.demoMode ? 'bg-sky-600' : 'bg-slate-200 dark:bg-slate-700'
            }`}
          >
            <span
              className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-xs transition-transform ${
                settings.demoMode ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        {/* Dynamic Real-Time Inactivity Check-In Interval */}
        <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-medium text-slate-800 dark:text-slate-200">
              <BellRing className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
              <span>Inactivity Check-In</span>
            </div>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {inactivityMinutes > 0 ? `${inactivityMinutes} min` : 'Off'}
            </span>
          </div>
          <div
            role="radiogroup"
            aria-label="Inactivity check-in interval"
            className="grid grid-cols-5 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg"
          >
            {INACTIVITY_OPTIONS.map((opt) => {
              const isSelected = inactivityMinutes === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  onClick={() => onInactivityMinutesChange(opt.value)}
                  className={`py-1 text-[11px] font-medium rounded-md transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
            Posts a gentle check-in if you go quiet after Cadence replies.
          </p>
        </div>

        {/* Custom Durations Form */}
        {showCustomize && (
          <form
            onSubmit={handleSaveDurations}
            className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3"
          >
            <div className="grid grid-cols-3 gap-2">
              <label className="block">
                <span className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Focus (m)
                </span>
                <input
                  type="number"
                  min={1}
                  max={120}
                  value={focusInput}
                  onChange={(e) => setFocusInput(e.target.value)}
                  className="w-full px-2 py-1.5 text-xs font-mono bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-sky-600"
                />
              </label>
              <label className="block">
                <span className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Short (m)
                </span>
                <input
                  type="number"
                  min={1}
                  max={60}
                  value={shortInput}
                  onChange={(e) => setShortInput(e.target.value)}
                  className="w-full px-2 py-1.5 text-xs font-mono bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-sky-600"
                />
              </label>
              <label className="block">
                <span className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Long (m)
                </span>
                <input
                  type="number"
                  min={1}
                  max={90}
                  value={longInput}
                  onChange={(e) => setLongInput(e.target.value)}
                  className="w-full px-2 py-1.5 text-xs font-mono bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:border-sky-600"
                />
              </label>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCustomize(false)}
                className="px-2.5 py-1 text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-3 py-1 text-xs font-medium text-white bg-slate-900 dark:bg-indigo-600 rounded-md hover:bg-slate-800 dark:hover:bg-indigo-500 cursor-pointer"
              >
                Apply
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Energy Level Selector */}
      <div className="p-5 border-b border-slate-200 dark:border-slate-800 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">Energy Level</span>
          <span className="text-[11px] text-slate-500 dark:text-slate-400 capitalize">
            {energyLevel}
          </span>
        </div>
        <div
          role="radiogroup"
          aria-label="Current energy level"
          className="grid grid-cols-3 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg"
        >
          {ENERGY_LEVELS.map((item) => {
            const active = item.id === energyLevel;
            return (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={active}
                title={item.hint}
                onClick={() => onEnergyChange(item.id)}
                className={`inline-flex items-center justify-center gap-1 py-1.5 px-1.5 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <EnergyIcon level={item.id} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
        <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
          {ENERGY_LEVELS.find((e) => e.id === energyLevel)?.hint}
        </p>
      </div>

      {/* Tutor Personality & Voice Selector */}
      <div className="p-5 border-b border-slate-200 dark:border-slate-800 space-y-4">
        <div className="space-y-2">
          <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">Tutor Personality</div>
          <div
            role="radiogroup"
            aria-label="Tutor personality"
            className="grid grid-cols-2 gap-1.5"
          >
            {TUTOR_PERSONALITIES.map((p, idx) => {
              const isActive = p.id === personality;
              const isFullSpan =
                idx === TUTOR_PERSONALITIES.length - 1 && TUTOR_PERSONALITIES.length % 2 === 1;
              return (
                <button
                  key={p.id}
                  type="button"
                  role="radio"
                  aria-checked={isActive}
                  onClick={() => onPersonalityChange(p.id)}
                  className={`px-2.5 py-2 text-xs font-medium rounded-lg border text-left transition-colors whitespace-nowrap truncate cursor-pointer focus-visible:outline-2 focus-visible:outline-sky-600 ${
                    isFullSpan ? 'col-span-2' : ''
                  } ${
                    isActive
                      ? 'bg-sky-50 dark:bg-sky-950/60 border-sky-300 dark:border-sky-600 text-sky-900 dark:text-sky-200'
                      : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700/70 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {p.label}
                </button>
              );
            })}
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
            {TUTOR_PERSONALITIES.find((p) => p.id === personality)?.description}
          </p>
        </div>

        <div className="space-y-2 pt-3 border-t border-slate-100 dark:border-slate-800">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">Voice</span>
            <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
              Locked in storage
            </span>
          </div>
          <div
            role="radiogroup"
            aria-label="Reading voice gender"
            className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg"
          >
            <button
              type="button"
              role="radio"
              aria-checked={voiceGender === 'female'}
              onClick={() => onVoiceGenderChange('female')}
              className={`py-1.5 px-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                voiceGender === 'female'
                  ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              Female (Kore)
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={voiceGender === 'male'}
              onClick={() => onVoiceGenderChange('male')}
              className={`py-1.5 px-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                voiceGender === 'male'
                  ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              Male (Charon)
            </button>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
            Strictly locked across English, Telugu, Tamil, Hindi, Kannada &amp; Malayalam.
          </p>
        </div>

        <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
          <span
            className={`text-[11px] leading-snug ${
              hasUnsavedTutorPrefs
                ? 'font-medium text-amber-700 dark:text-amber-400'
                : 'text-emerald-700 dark:text-emerald-400 font-medium'
            }`}
          >
            {hasUnsavedTutorPrefs
              ? 'Unsaved changes'
              : justSavedPrefs
                ? 'Preferences saved!'
                : 'Saved across reloads'}
          </span>
          <button
            type="button"
            onClick={handleSavePrefsClick}
            aria-label="Save tutor personality and voice preferences"
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg transition-colors cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-sky-600 ${
              hasUnsavedTutorPrefs
                ? 'bg-slate-900 dark:bg-indigo-600 text-white hover:bg-slate-800 dark:hover:bg-indigo-500 shadow-xs'
                : 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-900/60'
            }`}
          >
            {hasUnsavedTutorPrefs ? (
              <>
                <Save className="w-3.5 h-3.5" />
                <span>Save</span>
              </>
            ) : (
              <>
                <Check className="w-3.5 h-3.5" />
                <span>Saved</span>
              </>
            )}
          </button>
        </div>

        {/* Appearance / Strictly Persistent Theme Toggle */}
        <div className="space-y-2 pt-3 border-t border-slate-100 dark:border-slate-800">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">Appearance</span>
            <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
              Locked in storage
            </span>
          </div>
          <div
            role="radiogroup"
            aria-label="Color theme"
            className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg"
          >
            <button
              type="button"
              role="radio"
              aria-checked={theme === 'light'}
              onClick={() => onThemeChange('light')}
              className={`inline-flex items-center justify-center gap-1.5 py-1.5 px-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                theme === 'light'
                  ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <Sun className="w-3.5 h-3.5" />
              <span>Light</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={theme === 'dark'}
              onClick={() => onThemeChange('dark')}
              className={`inline-flex items-center justify-center gap-1.5 py-1.5 px-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                theme === 'dark'
                  ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <Moon className="w-3.5 h-3.5" />
              <span>Dark</span>
            </button>
          </div>
        </div>

        {/* Memory & Security */}
        <div className="space-y-2 pt-3 border-t border-slate-100 dark:border-slate-800">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              Memory &amp; Security
            </span>
            <span className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-700 dark:text-emerald-400">
              <Lock className="w-2.5 h-2.5 shrink-0" />
              <span>{isEncrypted ? 'Encrypted' : 'Protected'}</span>
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              onCloseMobile();
              onOpenMemory();
            }}
            title={
              isEncrypted
                ? `Inspect long-term memory (${memoryCount} saved, AES-GCM encrypted)`
                : `Inspect long-term memory (${memoryCount} saved)`
            }
            className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700/80 hover:border-slate-300 dark:hover:border-slate-600 transition-colors text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-sky-600"
          >
            <div className="flex items-center gap-2 min-w-0">
              <Brain className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
              <div className="min-w-0">
                <div className="text-xs font-medium text-slate-800 dark:text-slate-100 truncate">
                  Long-Term Memory
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {memoryCount} saved · {isEncrypted ? 'AES-GCM encrypted' : 'Local vault'}
                </div>
              </div>
            </div>
            <span className="text-[11px] font-medium text-sky-700 dark:text-sky-400 shrink-0">
              Manage
            </span>
          </button>
        </div>
      </div>

      {/* Saved Study Sessions */}
      <div className="p-5">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">Study History</h3>
          <button
            type="button"
            onClick={onNewSession}
            className="inline-flex items-center gap-1 text-xs font-medium text-sky-700 dark:text-sky-400 hover:text-sky-800 dark:hover:text-sky-300 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New</span>
          </button>
        </div>

        {!isAuthenticated ? (
          <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
            Sign in with Google or email to save your study chats and revisit past sessions across devices.
          </p>
        ) : sessions.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
            Your saved sessions will appear here once you send a message.
          </p>
        ) : (
          <ul className="space-y-1">
            {sessions.map((sess) => {
              const isSelected = sess.id === activeSessionId;
              return (
                <li key={sess.id} className="group flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      onSelectSession(sess.id);
                      onCloseMobile();
                    }}
                    className={`flex-1 text-left px-2.5 py-2 rounded-lg text-xs transition-colors min-w-0 cursor-pointer ${
                      isSelected
                        ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-900 dark:text-sky-200 font-medium'
                        : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <div className="truncate">{sess.title}</div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                      {sess.topic ? `${sess.topic} · ` : ''}
                      {sess.completedPomodoros} block{sess.completedPomodoros === 1 ? '' : 's'}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteSession(sess.id)}
                    aria-label={`Delete ${sess.title}`}
                    className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1.5 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 rounded-md transition-opacity cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      </div>

      {/* Profile & Account Footer */}
      <div className="shrink-0 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
        {user ? (
          <button
            type="button"
            onClick={() => {
              onCloseMobile();
              onOpenProfile();
            }}
            className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700/80 hover:border-slate-300 dark:hover:border-slate-600 transition-colors text-left cursor-pointer"
          >
            <div className="w-7 h-7 rounded-md bg-slate-900 dark:bg-indigo-600 text-white text-xs font-semibold flex items-center justify-center shrink-0">
              {(user.displayName || user.email || 'C').trim().charAt(0).toUpperCase()}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                {user.displayName || user.email || 'Profile & Settings'}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                Profile &amp; Settings
              </div>
            </div>
          </button>
        ) : (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onCloseMobile();
                onOpenProfile();
              }}
              className="flex-1 min-w-0 flex items-center gap-2.5 px-3 py-2 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700/80 hover:border-slate-300 dark:hover:border-slate-600 transition-colors text-left cursor-pointer"
            >
              <div className="w-7 h-7 rounded-md bg-slate-900 dark:bg-indigo-600 text-white flex items-center justify-center shrink-0">
                <UserIcon className="w-3.5 h-3.5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                  Profile &amp; Settings
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  Cache &amp; account
                </div>
              </div>
            </button>
            <button
              type="button"
              onClick={() => {
                onCloseMobile();
                onOpenAuth();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-slate-900 dark:bg-indigo-600 rounded-lg hover:bg-slate-800 dark:hover:bg-indigo-500 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>Sign In</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );

  if (isDesktop) {
    return (
      <aside className="w-80 shrink-0 h-full">
        {panelBody}
      </aside>
    );
  }

  if (!isOpenMobile) {
    return null;
  }

  return (
    <div className="fixed inset-0 z-50 flex">
      <div
        className="fixed inset-0 bg-slate-900/40"
        onClick={onCloseMobile}
        aria-hidden="true"
      />
      <aside className="relative w-80 max-w-[85vw] h-full z-10 shadow-xl">
        {panelBody}
      </aside>
    </div>
  );
});
