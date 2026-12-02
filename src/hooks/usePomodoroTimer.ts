import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { PomodoroMode, TimerSettings } from '../types/study';

interface UsePomodoroTimerOptions {
  initialCompletedCount?: number;
  onFocusComplete?: (
    nextMode: 'shortBreak' | 'longBreak',
    newCompletedCount: number,
    currentSettings: TimerSettings
  ) => void;
  onBreakComplete?: () => void;
}

function playGentleChime() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = [523.25, 659.25, 783.99]; // C5 -> E5 -> G5
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, ctx.currentTime + idx * 0.14);
      gain.gain.setValueAtTime(0.001, ctx.currentTime + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + idx * 0.14 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + idx * 0.14 + 0.55);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + idx * 0.14);
      osc.stop(ctx.currentTime + idx * 0.14 + 0.6);
    });
    window.setTimeout(() => {
      void ctx.close().catch(() => {
        // Ignore AudioContext close error
      });
    }, 1000);
  } catch {
    // Ignore browser audio context blocks
  }
}

export function getDurationSeconds(mode: PomodoroMode, settings: TimerSettings): number {
  if (settings.demoMode) {
    if (mode === 'focus') return 10;
    if (mode === 'shortBreak') return 5;
    return 8;
  }
  if (mode === 'focus') return Math.max(1, settings.focusMinutes) * 60;
  if (mode === 'shortBreak') return Math.max(1, settings.shortBreakMinutes) * 60;
  return Math.max(1, settings.longBreakMinutes) * 60;
}

export function usePomodoroSeconds(
  subscribeTick: (listener: () => void) => () => void,
  getSecondsSnapshot: () => number
): number {
  return useSyncExternalStore(subscribeTick, getSecondsSnapshot, getSecondsSnapshot);
}

export function usePomodoroTimer({
  initialCompletedCount = 0,
  onFocusComplete,
  onBreakComplete,
}: UsePomodoroTimerOptions) {
  const [settings, setSettings] = useState<TimerSettings>({
    focusMinutes: 25,
    shortBreakMinutes: 5,
    longBreakMinutes: 15,
    demoMode: false,
  });

  const [mode, setMode] = useState<PomodoroMode>('focus');
  const [isRunning, setIsRunning] = useState(false);
  const [completedPomodoros, setCompletedPomodoros] = useState(initialCompletedCount);

  const onFocusCompleteRef = useRef(onFocusComplete);
  const onBreakCompleteRef = useRef(onBreakComplete);
  onFocusCompleteRef.current = onFocusComplete;
  onBreakCompleteRef.current = onBreakComplete;

  const modeRef = useRef(mode);
  modeRef.current = mode;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const completedRef = useRef(completedPomodoros);
  completedRef.current = completedPomodoros;

  const secondsLeftRef = useRef<number>(
    getDurationSeconds('focus', {
      focusMinutes: 25,
      shortBreakMinutes: 5,
      longBreakMinutes: 15,
      demoMode: false,
    })
  );
  const tickListenersRef = useRef<Set<() => void>>(new Set());

  const emitSecondsChange = useCallback((nextSeconds: number) => {
    secondsLeftRef.current = nextSeconds;
    tickListenersRef.current.forEach((listener) => listener());
  }, []);

  const subscribeTick = useCallback((listener: () => void) => {
    tickListenersRef.current.add(listener);
    return () => {
      tickListenersRef.current.delete(listener);
    };
  }, []);

  const getSecondsSnapshot = useCallback(() => secondsLeftRef.current, []);

  useEffect(() => {
    setCompletedPomodoros(initialCompletedCount);
    completedRef.current = initialCompletedCount;
  }, [initialCompletedCount]);

  const totalSeconds = getDurationSeconds(mode, settings);

  const handlePhaseComplete = useCallback(
    (finishedMode: PomodoroMode, currentSettings: TimerSettings, currentCount: number) => {
      playGentleChime();
      if (finishedMode === 'focus') {
        const nextCount = currentCount + 1;
        completedRef.current = nextCount;
        setCompletedPomodoros(nextCount);
        const nextBreak: 'shortBreak' | 'longBreak' =
          nextCount % 4 === 0 ? 'longBreak' : 'shortBreak';
        const nextSecs = getDurationSeconds(nextBreak, currentSettings);
        modeRef.current = nextBreak;
        emitSecondsChange(nextSecs);
        setMode(nextBreak);
        setIsRunning(false);
        onFocusCompleteRef.current?.(nextBreak, nextCount, currentSettings);
      } else {
        const nextSecs = getDurationSeconds('focus', currentSettings);
        modeRef.current = 'focus';
        emitSecondsChange(nextSecs);
        setMode('focus');
        setIsRunning(false);
        onBreakCompleteRef.current?.();
      }
    },
    [emitSecondsChange]
  );

  useEffect(() => {
    if (!isRunning) return;

    const timer = window.setInterval(() => {
      const next = secondsLeftRef.current - 1;
      if (next <= 0) {
        window.clearInterval(timer);
        emitSecondsChange(0);
        handlePhaseComplete(
          modeRef.current,
          settingsRef.current,
          completedRef.current
        );
      } else {
        emitSecondsChange(next);
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [isRunning, handlePhaseComplete, emitSecondsChange]);

  const start = useCallback(() => setIsRunning(true), []);
  const pause = useCallback(() => setIsRunning(false), []);

  const reset = useCallback(() => {
    setIsRunning(false);
    const nextSecs = getDurationSeconds(modeRef.current, settingsRef.current);
    emitSecondsChange(nextSecs);
  }, [emitSecondsChange]);

  const switchMode = useCallback((nextMode: PomodoroMode) => {
    setIsRunning(false);
    modeRef.current = nextMode;
    setMode(nextMode);
    const nextSecs = getDurationSeconds(nextMode, settingsRef.current);
    emitSecondsChange(nextSecs);
  }, [emitSecondsChange]);

  const toggleDemoMode = useCallback(() => {
    setIsRunning(false);
    const updated: TimerSettings = {
      ...settingsRef.current,
      demoMode: !settingsRef.current.demoMode,
    };
    settingsRef.current = updated;
    setSettings(updated);
    const nextSecs = getDurationSeconds(modeRef.current, updated);
    emitSecondsChange(nextSecs);
  }, [emitSecondsChange]);

  const updateDurations = useCallback(
    (focusMinutes: number, shortBreakMinutes: number, longBreakMinutes: number) => {
      setIsRunning(false);
      const updated: TimerSettings = {
        ...settingsRef.current,
        focusMinutes: Math.max(1, Math.min(120, focusMinutes)),
        shortBreakMinutes: Math.max(1, Math.min(60, shortBreakMinutes)),
        longBreakMinutes: Math.max(1, Math.min(90, longBreakMinutes)),
      };
      settingsRef.current = updated;
      setSettings(updated);
      const nextSecs = getDurationSeconds(modeRef.current, updated);
      emitSecondsChange(nextSecs);
    },
    [emitSecondsChange]
  );

  const skipPhase = useCallback(() => {
    handlePhaseComplete(modeRef.current, settingsRef.current, completedRef.current);
  }, [handlePhaseComplete]);

  return useMemo(
    () => ({
      mode,
      totalSeconds,
      isRunning,
      completedPomodoros,
      settings,
      subscribeTick,
      getSecondsSnapshot,
      start,
      pause,
      reset,
      switchMode,
      toggleDemoMode,
      updateDurations,
      skipPhase,
    }),
    [
      mode,
      totalSeconds,
      isRunning,
      completedPomodoros,
      settings,
      subscribeTick,
      getSecondsSnapshot,
      start,
      pause,
      reset,
      switchMode,
      toggleDemoMode,
      updateDurations,
      skipPhase,
    ]
  );
}
