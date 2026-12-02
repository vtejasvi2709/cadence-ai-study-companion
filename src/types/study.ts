export type PomodoroMode = 'focus' | 'shortBreak' | 'longBreak';

export type TutorPersonality = 'coach' | 'socratic' | 'concise' | 'storyteller' | 'mimic';

export type VoiceGender = 'female' | 'male';

export type ThemeMode = 'light' | 'dark';

export type EnergyLevel = 'energized' | 'normal' | 'tired';

export const ENERGY_LEVELS: Array<{
  id: EnergyLevel;
  label: string;
  hint: string;
}> = [
  { id: 'energized', label: 'Energized', hint: 'Upbeat pace & deeper challenges' },
  { id: 'normal', label: 'Normal', hint: 'Balanced conversational flow' },
  { id: 'tired', label: 'Tired', hint: 'Gentle, bite-sized steps' },
];

export const TUTOR_PERSONALITIES: Array<{
  id: TutorPersonality;
  label: string;
  description: string;
}> = [
  {
    id: 'coach',
    label: 'Warm Coach',
    description: 'Encouraging, patient step-by-step support.',
  },
  {
    id: 'socratic',
    label: 'Socratic',
    description: 'Guides you with questions so you discover answers.',
  },
  {
    id: 'concise',
    label: 'Concise',
    description: 'High-yield takeaways and core essentials.',
  },
  {
    id: 'storyteller',
    label: 'Storyteller',
    description: 'Everyday analogies and intuitive mental models.',
  },
  {
    id: 'mimic',
    label: 'Mimic Style',
    description: 'Mirrors your own tone, pacing, and phrasing style.',
  },
];

export interface TimerSettings {
  focusMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  demoMode: boolean;
}

export interface AttachmentItem {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: 'image' | 'pdf' | 'audio' | 'docx' | 'pptx' | 'text';
  base64Data: string; // raw base64 without data URL prefix
  extractedText?: string; // extracted client-side text for docx/pptx/txt/md
  previewUrl?: string; // object URL or data URL for UI previews
  transcript?: string;
}

export interface QuizQuestion {
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
}

export interface QuizData {
  intro: string;
  questions: QuizQuestion[];
}

export type MemoryCategory = 'topic' | 'weak_area' | 'goal' | 'preference' | 'context';

export interface MemoryEntry {
  id: string;
  category: MemoryCategory;
  content: string;
  updatedAtMs: number;
}

export interface GeneratedImageData {
  base64Data: string;
  mimeType: string;
  svgContent?: string;
  prompt?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAtMs: number;
  attachments?: AttachmentItem[];
  attachmentLabels?: string[];
  generatedImage?: GeneratedImageData;
  isCheckIn?: boolean;
  isNudge?: boolean;
  sendFailed?: boolean;
  errorReason?: string;
  quiz?: QuizData;
}

export interface StudySession {
  id: string;
  title: string;
  topic: string;
  completedPomodoros: number;
  createdAtMs: number;
  updatedAtMs: number;
}
