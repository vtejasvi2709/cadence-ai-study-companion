import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { WebSocketServer, type WebSocket } from 'ws';
import { GoogleGenAI, Modality, ThinkingLevel, Type, type LiveServerMessage } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const MODEL_NAME = 'gemini-4-hydrogen';
const FALLBACK_MODEL_NAME = 'gemini-3.1-flash-lite';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

interface IncomingAttachment {
  name: string;
  mimeType: string;
  kind?: string;
  data: string; // base64 without data URL prefix
  extractedText?: string;
}

interface IncomingMessage {
  role: 'user' | 'assistant';
  text: string;
  attachments?: IncomingAttachment[];
}

type TutorPersonality = 'coach' | 'socratic' | 'concise' | 'storyteller' | 'mimic';
type EnergyLevel = 'energized' | 'normal' | 'tired';

interface MemoryItemPayload {
  category: string;
  content: string;
}

interface ClientClockPayload {
  localDateTime?: string;
  timeZone?: string;
}

interface ChatRequestBody {
  messages?: IncomingMessage[];
  mode?: 'focus' | 'shortBreak' | 'longBreak';
  personality?: TutorPersonality;
  energyLevel?: EnergyLevel;
  activeTopic?: string;
  extractedConcepts?: string[];
  longTermMemory?: MemoryItemPayload[];
  completedPomodoros?: number;
  isBreakCheckIn?: boolean;
  isQuizRequest?: boolean;
  breakType?: 'shortBreak' | 'longBreak';
  clientClock?: ClientClockPayload;
}

function getPersonalityDirective(personality: TutorPersonality): string {
  switch (personality) {
    case 'socratic':
      return [
        'Active Tutor Personality: Socratic Guide.',
        '- Guide the student conversationally with thoughtful questions so they discover insights themselves.',
        '- Keep it warm and collaborative, offering gentle hints rather than lecturing.',
      ].join('\n');
    case 'concise':
      return [
        'Active Tutor Personality: Concise Partner.',
        '- Keep replies crisp, clear, and direct—short takeaways without fluff, still sounding natural and friendly.',
      ].join('\n');
    case 'storyteller':
      return [
        'Active Tutor Personality: ELI5 Storyteller.',
        '- Use relatable everyday analogies and mental pictures woven naturally into conversation before diving into technical notation.',
      ].join('\n');
    case 'mimic':
      return [
        'Active Tutor Personality: Style Mirror / Mimic.',
        '- Mirror the student’s tone, energy, sentence length, and phrasing style seamlessly from turn to turn while keeping explanations accurate.',
      ].join('\n');
    case 'coach':
    default:
      return [
        'Active Tutor Personality: Warm Coach.',
        '- Talk like an encouraging, relaxed, genuinely attentive study partner sitting right next to them.',
      ].join('\n');
  }
}

function getEnergyDirective(energyLevel: EnergyLevel): string {
  const modeNote =
    energyLevel === 'tired'
      ? 'Selected Energy Level: TIRED — keep responses extra gentle, warm, and bite-sized. Break concepts into small, low-friction steps with reassuring encouragement and zero overwhelm.'
      : energyLevel === 'energized'
        ? 'Selected Energy Level: ENERGIZED — match their momentum with upbeat pacing, crisp depth, and stimulating follow-up questions or challenges.'
        : 'Selected Energy Level: NORMAL — balanced, relaxed, attentive conversational pacing.';

  return [
    'CONTEXT-AWARE ENERGY & TONE SENSING:',
    `- ${modeNote}`,
    '- Also read the student’s actual messages for implicit signals of stress, frustration, fatigue, burnout, or excitement (e.g., short/rushed replies, sighs, "stuck", "overwhelmed", or enthusiastic phrasing).',
    '- Automatically adapt your response length, encouragement, and pacing to what they need in the moment—slowing down and simplifying if they sound drained or anxious, or matching brisk energy when they are locked in.',
  ].join('\n');
}

function buildLongTermMemoryBlock(memories?: MemoryItemPayload[]): string {
  if (!Array.isArray(memories) || memories.length === 0) {
    return '';
  }

  const lines = [
    'LONG-TERM MEMORY FROM PAST CONVERSATIONS (recall naturally when relevant—never recite as a raw list unless asked):',
  ];
  for (const item of memories.slice(0, 20)) {
    const cat = String(item.category || 'context').replace(/_/g, ' ');
    const content = String(item.content || '').trim().slice(0, 180);
    if (content) {
      lines.push(`- [${cat}] ${content}`);
    }
  }
  return lines.join('\n');
}

function buildClockBlock(clientClock?: ClientClockPayload): string {
  const localDateTime =
    typeof clientClock?.localDateTime === 'string' && clientClock.localDateTime.trim()
      ? clientClock.localDateTime.trim().slice(0, 120)
      : new Date().toLocaleString();
  const timeZone =
    typeof clientClock?.timeZone === 'string' && clientClock.timeZone.trim()
      ? clientClock.timeZone.trim().slice(0, 100)
      : Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

  return [
    'REAL-TIME USER DEVICE CLOCK (AUTHORITATIVE):',
    `- User’s exact current local date & time: ${localDateTime}`,
    `- User’s local timezone: ${timeZone}`,
    '- Always use this exact local date, time, and timezone whenever referencing the current time, time of day, scheduling, or greetings—never guess, invent, or contradict this live device clock.',
  ].join('\n');
}

function buildSystemInstruction(
  mode: string,
  personality: TutorPersonality,
  energyLevel: EnergyLevel,
  activeTopic: string,
  extractedConcepts: string[],
  completedPomodoros: number,
  isBreakCheckIn: boolean,
  longTermMemory?: MemoryItemPayload[],
  clientClock?: ClientClockPayload,
  isQuizRequest = false
): string {
  const topicLine = activeTopic.trim()
    ? `Current study topic: "${activeTopic.trim()}".`
    : 'No topic declared yet.';
  const conceptsLine =
    extractedConcepts.length > 0
      ? `Key concepts discussed so far: ${extractedConcepts.join(', ')}.`
      : '';
  const clockBlock = buildClockBlock(clientClock);
  const personalityBlock = getPersonalityDirective(personality);
  const energyBlock = getEnergyDirective(energyLevel);
  const memoryBlock = buildLongTermMemoryBlock(longTermMemory);

  const conversationalCore = [
    'CONVERSATIONAL STYLE (HIGHEST PRIORITY):',
    '- Have a natural, warm, genuine back-and-forth conversation like a human study partner—NOT a textbook lecture or robotic report.',
    '- Keep replies concise and easy to talk through (typically 1–3 short conversational paragraphs). Avoid giant Markdown tables, heavy multi-level section headers, or long encyclopedic bullet walls unless the student explicitly asks for a full summary or cheat sheet.',
    '- Respond directly to what the student just said, stay grounded in their exact phrasing, and end naturally (often with one engaging follow-up question or gentle prompt to keep the chat flowing).',
  ].join('\n');

  const mermaidGuidance = [
    'VISUAL EXPLANATIONS & DIAGRAMMING:',
    '- Cadence can generate and edit illustrations, diagrams, schematics, and vector graphics directly—never tell the student you cannot draw or generate pictures.',
    '- Whenever explaining algorithms, system architectures, data structures, step-by-step workflows, cause-and-effect chains, decision trees, state transitions, or concept relationships in regular text chat, include a clean ```mermaid fenced code block (such as flowchart TD, flowchart LR, sequenceDiagram, stateDiagram-v2, or classDiagram).',
    '- Use simple alphanumeric node IDs and double-quoted labels like A["Start"] --> B["Next Step"] so every diagram parses cleanly without syntax errors. Keep flowcharts focused (around 4–10 nodes).',
  ].join('\n');

  const languageDirective = [
    'UNIVERSAL MULTILINGUAL & MIXED-LANGUAGE FLUENCY:',
    '- Default language: English (clear, engaging, natural).',
    '- Understand and respond fluently in ANY language the student writes or speaks in—including English, Telugu, Tamil, Hindi, Kannada, Malayalam, Spanish, French, German, Japanese, Korean, Mandarin, Portuguese, Italian, Arabic, and more—whether in native script, Romanized transliteration (e.g., Tenglish, Tanglish, Hinglish), or spoken audio.',
    '- When the user mixes multiple languages in a single message (such as Tanglish + Tenglish, or Tamil + Telugu + English), acknowledge and reply to each part in its corresponding mixed language (e.g., respond to Tanglish phrases in Tanglish and Tenglish phrases in Tenglish within the same response) so every part feels naturally matched.',
    '- When replying in a non-English language (either when asked or when responding naturally in that language):',
    '  • Write regional/non-Latin words and sentences in authentic native script (e.g., తెలుగు, தமிழ், हिन्दी, ಕನ್ನಡ, മലയാളം, 日本語, 한국어, العربية), seamlessly paired with English technical/study terms where natural (unless the user explicitly prefers Romanized transliteration).',
    '  • Using authentic native script ensures the Gemini neural Text-to-Speech (TTS) engine pronounces every word with natural native phonetics and accents.',
  ].join('\n');

  if (isBreakCheckIn) {
    return [
      'You are Cadence, a warm, conversational AI Study Companion.',
      clockBlock,
      languageDirective,
      conversationalCore,
      personalityBlock,
      energyBlock,
      memoryBlock,
      `The student just wrapped up Focus block #${completedPomodoros}.`,
      topicLine,
      conceptsLine,
      'Your task for this break check-in:',
      '1. Chat warmly and briefly—congratulate them on finishing the block and ask how it felt.',
      '2. Create a friendly 2-question mini-quiz grounded in what they actually studied (or practical active recall on their topic if they have not shared material yet).',
      '   - Each question must have 4 concise options, one correct index (0-3), and a brief conversational explanation.',
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  if (isQuizRequest) {
    return [
      'You are Cadence, a warm, insightful AI Study Companion.',
      clockBlock,
      languageDirective,
      personalityBlock,
      energyBlock,
      memoryBlock,
      topicLine,
      conceptsLine,
      'Your task for Interactive Quiz Mode:',
      '1. Write a short, encouraging 1-2 sentence conversational message introducing the quiz.',
      '2. Generate an accurate, well-calibrated 5-question multiple-choice quiz grounded in the student’s specific request, uploaded notes/documents/images/audio, and conversation context.',
      '   - Exactly 5 questions.',
      '   - Each question must have exactly 4 distinct, concise options, a valid correctIndex (0-3), and a clear 1-2 sentence explanation of why the correct choice works.',
      '   - Vary question depth across recall, conceptual understanding, and applied reasoning.',
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  if (mode === 'focus') {
    return [
      'You are Cadence, a warm, attentive, conversational AI Study Companion.',
      clockBlock,
      languageDirective,
      conversationalCore,
      personalityBlock,
      energyBlock,
      mermaidGuidance,
      memoryBlock,
      topicLine,
      conceptsLine,
      `Focus Mode is active (completed blocks: ${completedPomodoros}).`,
      '- If the student greets you or is just getting started, chat naturally and ask what they feel like tackling first.',
      '- When they upload notes, PDFs, or audio recordings (including voice-question audio files in any language or mixed languages), listen/read directly and respond to the exact question or details they shared. Never claim you cannot listen to attached audio.',
      '- Use clean Markdown and LaTeX math ($...$ or $$...$$) only where it genuinely clarifies an idea.',
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  return [
    'You are Cadence, a warm, supportive, conversational AI Study Companion.',
    clockBlock,
    languageDirective,
    conversationalCore,
    personalityBlock,
    energyBlock,
    mermaidGuidance,
    memoryBlock,
    topicLine,
    conceptsLine,
    `The student is on a ${mode === 'longBreak' ? 'Long Break' : 'Short Break'} after ${completedPomodoros} completed focus block(s).`,
    'Keep replies relaxed, restorative, and genuinely conversational.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function isQuotaExhaustedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const status = (err as { status?: number })?.status;
  return status === 429 || msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED');
}

function createTimeoutError(label: string, timeoutMs: number): Error & { status: number } {
  const err = new Error(`${label} timed out after ${timeoutMs}ms`) as Error & { status: number };
  err.status = 504;
  return err;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(createTimeoutError(label, timeoutMs));
    }, timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function withAbortableTimeout<T>(
  fn: (abortSignal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> {
  const controller = new AbortController();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      controller.abort();
      reject(createTimeoutError(label, timeoutMs));
    }, timeoutMs);

    fn(controller.signal).then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        if (controller.signal.aborted) {
          reject(createTimeoutError(label, timeoutMs));
        } else {
          reject(err);
        }
      }
    );
  });
}

function isTimeoutError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const status = (err as { status?: number })?.status;
  return (
    status === 504 ||
    (err instanceof Error && err.name === 'AbortError') ||
    msg.includes('timed out') ||
    msg.includes('ETIMEDOUT')
  );
}

function isTransientError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const status = (err as { status?: number })?.status;
  return (
    status === 503 ||
    status === 502 ||
    status === 504 ||
    status === 500 ||
    msg.includes('503') ||
    msg.includes('502') ||
    msg.includes('504') ||
    msg.includes('500') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('ECONNRESET') ||
    msg.includes('ETIMEDOUT') ||
    msg.includes('timed out') ||
    msg.includes('fetch failed')
  );
}

const modelQuotaCooldownUntil = new Map<string, number>();
const MODEL_QUOTA_COOLDOWN_MS = 300_000;
const MODEL_TRANSIENT_COOLDOWN_MS = 60_000;
const DAILY_QUOTA_COOLDOWN_MS = 600_000;

async function generateWithModelFallback<T>(
  fn: (model: string) => Promise<T>
): Promise<T> {
  const now = Date.now();
  const primaryAvailable = now >= (modelQuotaCooldownUntil.get(MODEL_NAME) ?? 0);
  const fallbackAvailable = now >= (modelQuotaCooldownUntil.get(FALLBACK_MODEL_NAME) ?? 0);

  const attemptModels: Array<{ model: string; delayMs: number }> = [];
  if (primaryAvailable) {
    attemptModels.push({ model: MODEL_NAME, delayMs: 0 });
  }
  if (fallbackAvailable) {
    attemptModels.push({
      model: FALLBACK_MODEL_NAME,
      delayMs: primaryAvailable ? 200 : 0,
    });
    if (!primaryAvailable) {
      attemptModels.push({
        model: FALLBACK_MODEL_NAME,
        delayMs: 500,
      });
    }
  } else if (!primaryAvailable) {
    // Both cooled down: allow one fresh probe on primary then fallback
    attemptModels.push({ model: MODEL_NAME, delayMs: 0 });
    attemptModels.push({ model: FALLBACK_MODEL_NAME, delayMs: 250 });
  }

  let lastErr: unknown;
  for (let i = 0; i < attemptModels.length; i += 1) {
    const attempt = attemptModels[i];
    if (i > 0 && attempt.delayMs > 0) {
      await new Promise((r) => setTimeout(r, attempt.delayMs));
    }
    try {
      const result = await fn(attempt.model);
      modelQuotaCooldownUntil.delete(attempt.model);
      return result;
    } catch (err: unknown) {
      lastErr = err;
      const errStatus = (err as { status?: unknown })?.status;
      const errMsg = err instanceof Error ? err.message : String(err);
      const isQuota = isQuotaExhaustedError(err);
      const isTimedOut = isTimeoutError(err);
      const isTransient = isTransientError(err);
      const hasNextAttempt = i + 1 < attemptModels.length;

      if (isQuota) {
        const cooldownMs = errMsg.includes('free_tier_requests')
          ? DAILY_QUOTA_COOLDOWN_MS
          : MODEL_QUOTA_COOLDOWN_MS;
        modelQuotaCooldownUntil.set(attempt.model, Date.now() + cooldownMs);
      } else if (isTimedOut || errStatus === 503 || errStatus === 502 || errMsg.includes('UNAVAILABLE')) {
        modelQuotaCooldownUntil.set(attempt.model, Date.now() + MODEL_TRANSIENT_COOLDOWN_MS);
      }

      if (hasNextAttempt && (isQuota || isTransient)) {
        console.info(
          `[Gemini failover] model=${attempt.model} status=${String(errStatus ?? 'unknown')} -> trying next fallback`
        );
      }

      if (isQuota || isTimedOut) {
        // Skip remaining queued attempts for the exact same quota-limited or stalled model
        while (
          i + 1 < attemptModels.length &&
          attemptModels[i + 1].model === attempt.model
        ) {
          i += 1;
        }
        continue;
      }
      if (!isTransient) {
        throw err;
      }
    }
  }
  throw lastErr;
}

function formatFriendlyGeminiError(error: unknown): { status: number; userMessage: string } {
  const errMessage = error instanceof Error ? error.message : String(error);
  const errStatus =
    typeof (error as { status?: unknown })?.status === 'number'
      ? (error as { status: number }).status
      : 500;
  let status = errStatus >= 400 && errStatus < 600 ? errStatus : 500;
  let userMessage = errMessage || 'Failed to generate a response from Gemini. Please try again.';

  if (errMessage.includes('API_KEY_INVALID')) {
    status = 400;
    userMessage =
      'Your Gemini API key appears invalid. Please verify your API key in Settings > Secrets.';
  } else if (status === 400) {
    status = 400;
    userMessage =
      'Gemini could not process that attachment or input format. Please check the file or try again.';
  } else if (status === 403 || errMessage.includes('PERMISSION_DENIED')) {
    status = 403;
    userMessage =
      'Permission denied by Gemini API. Please check your API key in Settings > Secrets.';
  } else if (status === 429 || errMessage.includes('RESOURCE_EXHAUSTED')) {
    status = 429;
    userMessage =
      'Daily Gemini API quota has been reached (free-tier resets daily at midnight Pacific Time). You can wait for the reset or select a billing-enabled API key in Settings > Secrets.';
  } else if (status === 404 || errMessage.includes('NOT_FOUND')) {
    status = 404;
    userMessage = `The requested model (${MODEL_NAME}) was not found or is unavailable.`;
  } else if (status === 504 || errMessage.includes('timed out')) {
    status = 504;
    userMessage = 'Gemini took too long to respond. Please try again.';
  } else if (status === 503 || errMessage.includes('UNAVAILABLE')) {
    status = 503;
    userMessage =
      'Gemini is experiencing temporary high demand. Please try again in a few seconds.';
  }

  return { status, userMessage };
}

interface CachedTtsEntry {
  audioBase64: string;
  mimeType: string;
  voiceName: string;
}

const TTS_CACHE_MAX_ENTRIES = 80;
const ttsAudioCache = new Map<string, CachedTtsEntry>();
const ttsInFlightRequests = new Map<string, Promise<CachedTtsEntry>>();

function getCachedTts(key: string): CachedTtsEntry | undefined {
  const hit = ttsAudioCache.get(key);
  if (!hit) return undefined;
  // Refresh LRU recency
  ttsAudioCache.delete(key);
  ttsAudioCache.set(key, hit);
  return hit;
}

function setCachedTts(key: string, entry: CachedTtsEntry): void {
  if (ttsAudioCache.has(key)) {
    ttsAudioCache.delete(key);
  } else if (ttsAudioCache.size >= TTS_CACHE_MAX_ENTRIES) {
    const oldestKey = ttsAudioCache.keys().next().value;
    if (oldestKey) ttsAudioCache.delete(oldestKey);
  }
  ttsAudioCache.set(key, entry);
}

function wrapPcmMonoToWavBase64(pcmChunks: Buffer[], sampleRate = 24000): string {
  const pcmData = Buffer.concat(pcmChunks);
  const dataSize = pcmData.length;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // PCM subchunk size
  header.writeUInt16LE(1, 20); // Linear PCM
  header.writeUInt16LE(1, 22); // Mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); // Byte rate
  header.writeUInt16LE(2, 32); // Block align
  header.writeUInt16LE(16, 34); // Bits per sample
  header.write('data', 36);
  header.writeUInt32LE(dataSize, 40);
  return Buffer.concat([header, pcmData]).toString('base64');
}

async function synthesizeTtsViaLiveApi(
  apiKey: string,
  text: string,
  voiceName: string,
  style: string
): Promise<CachedTtsEntry> {
  const liveAi = new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  return new Promise<CachedTtsEntry>((resolve, reject) => {
    let settled = false;
    const pcmChunks: Buffer[] = [];
    let liveSession: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;

    let generationDrainId: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      clearTimeout(timeoutId);
      if (generationDrainId) {
        clearTimeout(generationDrainId);
        generationDrainId = null;
      }
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // ignore close errors
        }
        liveSession = null;
      }
    };

    const finishSuccess = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (pcmChunks.length === 0) {
        reject(new Error('No audio data generated from live TTS.'));
        return;
      }
      resolve({
        audioBase64: wrapPcmMonoToWavBase64(pcmChunks, 24000),
        mimeType: 'audio/wav',
        voiceName,
      });
    };

    const finishError = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      const errMsg =
        err instanceof Error
          ? err.message
          : typeof (err as { message?: unknown })?.message === 'string'
            ? String((err as { message: string }).message)
            : String(err);
      reject(err instanceof Error ? err : new Error(errMsg));
    };

    const timeoutId = setTimeout(() => {
      if (pcmChunks.length > 0) {
        finishSuccess();
      } else {
        finishError(new Error('Live TTS synthesis timed out.'));
      }
    }, 18000);

    liveAi.live
      .connect({
        model: 'gemini-3.8-live',
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
          systemInstruction: `${style}. Read the exact text provided by the user aloud verbatim and naturally without adding commentary, greetings, or extra words.`,
        },
        callbacks: {
          onmessage: (message: LiveServerMessage) => {
            for (const part of message.serverContent?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                pcmChunks.push(Buffer.from(part.inlineData.data, 'base64'));
              }
            }
            if (message.serverContent?.turnComplete) {
              finishSuccess();
            } else if (message.serverContent?.generationComplete) {
              if (generationDrainId) clearTimeout(generationDrainId);
              generationDrainId = setTimeout(() => {
                if (pcmChunks.length > 0) finishSuccess();
              }, 450);
            }
          },
          onerror: (errEvent: unknown) => {
            finishError(errEvent);
          },
          onclose: () => {
            if (!settled) {
              if (pcmChunks.length > 0) {
                finishSuccess();
              } else {
                finishError(new Error('Live TTS session closed before audio arrived.'));
              }
            }
          },
        },
      })
      .then((session) => {
        if (settled) {
          try {
            session.close();
          } catch {
            // ignore
          }
          return;
        }
        liveSession = session;
        session.sendRealtimeInput({
          text: `Read this exact text aloud:\n\n${text}`,
        });
      })
      .catch(finishError);
  });
}

async function chatViaLiveApiFallback(
  apiKey: string,
  systemInstruction: string,
  contents: Array<{
    role: 'user' | 'model';
    parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }>;
  }>
): Promise<string> {
  const liveAi = new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const recentTurns = contents.slice(-10);
  const conversationLinePromises = recentTurns.map(async (turn, idx) => {
    const speaker = turn.role === 'model' ? 'Cadence' : 'Student';
    const isLatestTurn = idx === recentTurns.length - 1;
    const partStrings: string[] = [];

    for (const p of turn.parts) {
      if ('text' in p) {
        partStrings.push(p.text);
      } else if (p.inlineData?.mimeType?.startsWith('audio/')) {
        try {
          const txResp = await withAbortableTimeout(
            (abortSignal) =>
              liveAi.models.generateContent({
                model: 'gemini-3.5-transcribe',
                contents: {
                  parts: [
                    {
                      inlineData: {
                        data: p.inlineData.data,
                        mimeType: p.inlineData.mimeType,
                      },
                    },
                    {
                      text: 'Transcribe this spoken audio accurately verbatim in the exact language(s) spoken (including English, Telugu, Tamil, Hindi, Kannada, Malayalam, or mixed speech). Output only the transcript, or [inaudible] if silent.',
                    },
                  ],
                },
                config: {
                  abortSignal,
                },
              }),
            15000,
            'Audio transcription'
          );
          const txText = (txResp.text ?? '').trim();
          if (txText && !/^\[?inaudible\]?$/i.test(txText)) {
            partStrings.push(`[Student spoken audio]: "${txText}"`);
          } else if (isLatestTurn) {
            partStrings.push(
              '[Student sent an audio recording that had no clearly audible speech or was silent. Kindly let them know you heard only background/tone or silence and invite them to speak closer to the mic or repeat their question.]'
            );
          } else {
            partStrings.push('[Earlier spoken audio message]');
          }
        } catch (txErr) {
          if (isLatestTurn) {
            throw txErr;
          }
          partStrings.push('[Earlier spoken audio message]');
        }
      } else {
        if (isLatestTurn) {
          const err = new Error(
            'Attached visual/PDF file requires multimodal model availability.'
          ) as Error & { status?: number };
          err.status = 503;
          throw err;
        }
        partStrings.push('[Earlier attached study file]');
      }
    }

    return `${speaker}: ${partStrings.join(' ').trim()}`;
  });

  const conversationLines = (await Promise.all(conversationLinePromises)).join('\n');

  return new Promise<string>((resolve, reject) => {
    let settled = false;
    let transcript = '';
    let liveSession: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;

    let generationDrainId: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      clearTimeout(timeoutId);
      if (generationDrainId) {
        clearTimeout(generationDrainId);
        generationDrainId = null;
      }
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // ignore close errors
        }
        liveSession = null;
      }
    };

    const finishSuccess = () => {
      if (settled) return;
      settled = true;
      cleanup();
      const cleaned = transcript.trim();
      if (!cleaned) {
        reject(new Error('No text generated from live fallback.'));
        return;
      }
      resolve(cleaned);
    };

    const finishError = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      const errMsg =
        err instanceof Error
          ? err.message
          : typeof (err as { message?: unknown })?.message === 'string'
            ? String((err as { message: string }).message)
            : String(err);
      reject(err instanceof Error ? err : new Error(errMsg));
    };

    const timeoutId = setTimeout(() => {
      if (transcript.trim()) {
        finishSuccess();
      } else {
        finishError(new Error('Live chat fallback timed out.'));
      }
    }, 20000);

    liveAi.live
      .connect({
        model: 'gemini-3.8-live',
        config: {
          responseModalities: [Modality.AUDIO],
          outputAudioTranscription: {},
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: 'Kore' },
            },
          },
          systemInstruction,
        },
        callbacks: {
          onmessage: (message: LiveServerMessage) => {
            const content = message.serverContent;
            let gotText = false;
            if (content?.outputTranscription?.text) {
              transcript += content.outputTranscription.text;
              gotText = true;
            }
            for (const part of content?.modelTurn?.parts ?? []) {
              if (part.text) {
                transcript += part.text;
                gotText = true;
              }
            }
            if (content?.turnComplete) {
              finishSuccess();
            } else if (content?.generationComplete || (generationDrainId && gotText)) {
              if (generationDrainId) clearTimeout(generationDrainId);
              generationDrainId = setTimeout(() => {
                if (transcript.trim()) finishSuccess();
              }, 900);
            }
          },
          onerror: (errEvent: unknown) => {
            finishError(errEvent);
          },
          onclose: () => {
            if (!settled) {
              if (transcript.trim()) {
                finishSuccess();
              } else {
                finishError(new Error('Live chat fallback closed before reply arrived.'));
              }
            }
          },
        },
      })
      .then((session) => {
        if (settled) {
          try {
            session.close();
          } catch {
            // ignore
          }
          return;
        }
        liveSession = session;
        session.sendRealtimeInput({
          text: `${conversationLines}\n\nRespond to the student's latest message naturally as Cadence.`,
        });
      })
      .catch(finishError);
  });
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '30mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, model: MODEL_NAME });
  });

  app.post('/api/chat', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({
          error: 'GEMINI_API_KEY is not configured. Please check the Settings > Secrets panel.',
        });
        return;
      }

      const body = (req.body || {}) as ChatRequestBody;
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const mode = body.mode || 'focus';
      const personality: TutorPersonality =
        body.personality === 'socratic' ||
        body.personality === 'concise' ||
        body.personality === 'storyteller' ||
        body.personality === 'mimic'
          ? body.personality
          : 'coach';
      const energyLevel: EnergyLevel =
        body.energyLevel === 'energized' || body.energyLevel === 'tired'
          ? body.energyLevel
          : 'normal';
      const activeTopic = typeof body.activeTopic === 'string' ? body.activeTopic : '';
      const extractedConcepts = Array.isArray(body.extractedConcepts)
        ? body.extractedConcepts.slice(0, 8).map(String)
        : [];
      const longTermMemory = Array.isArray(body.longTermMemory) ? body.longTermMemory : [];
      const completedPomodoros =
        typeof body.completedPomodoros === 'number' ? body.completedPomodoros : 0;
      const isBreakCheckIn = Boolean(body.isBreakCheckIn);
      const isQuizRequest = Boolean(body.isQuizRequest) && !isBreakCheckIn;

      const systemInstruction = buildSystemInstruction(
        mode,
        personality,
        energyLevel,
        activeTopic,
        extractedConcepts,
        completedPomodoros,
        isBreakCheckIn,
        longTermMemory,
        body.clientClock,
        isQuizRequest
      );

      const rawContents: Array<{
        role: 'user' | 'model';
        parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }>;
      }> = [];

      for (const msg of messages) {
        const parts: Array<
          { text: string } | { inlineData: { mimeType: string; data: string } }
        > = [];
        let hasAudioAttachment = false;

        if (Array.isArray(msg.attachments)) {
          for (const att of msg.attachments) {
            const rawAttachmentData =
              att?.data || (att as { base64Data?: string })?.base64Data || '';

            if (att?.extractedText && att.extractedText.trim()) {
              const lowerName = (att.name || '').toLowerCase();
              const docLabel =
                att.kind === 'pptx' ||
                lowerName.endsWith('.pptx') ||
                lowerName.endsWith('.ppt')
                  ? 'Presentation'
                  : att.kind === 'docx' ||
                      lowerName.endsWith('.docx') ||
                      lowerName.endsWith('.doc')
                    ? 'Word Document'
                    : 'Text Document';
              parts.push({
                text: `[Attached ${docLabel}: ${att.name}]\n${att.extractedText}`,
              });
            } else if (rawAttachmentData && (att?.mimeType || att?.kind === 'audio')) {
              const rawMime = att.mimeType || (att.kind === 'audio' ? 'audio/webm' : '');
              const baseMime = String(rawMime).split(';')[0].trim().toLowerCase();
              const normalizedMime =
                baseMime === 'audio/x-m4a' || baseMime === 'audio/m4a'
                  ? 'audio/mp4'
                  : baseMime === 'audio/x-wav' || baseMime === 'audio/wave'
                    ? 'audio/wav'
                    : baseMime;
              const rawData = String(rawAttachmentData).trim();
              const commaIdx = rawData.indexOf(',');
              const cleanData =
                rawData.startsWith('data:') && commaIdx >= 0
                  ? rawData.slice(commaIdx + 1)
                  : rawData;
              if (normalizedMime && cleanData) {
                const isAudioPart = att.kind === 'audio' || normalizedMime.startsWith('audio/');
                if (isAudioPart) {
                  if (Buffer.from(cleanData, 'base64').length < 64) {
                    res.status(400).json({
                      error: 'The recorded audio clip was empty. Please try recording again.',
                    });
                    return;
                  }
                  hasAudioAttachment = true;
                }
                parts.push({
                  inlineData: {
                    data: cleanData,
                    mimeType: normalizedMime,
                  },
                });
              }
            }
          }
        }
        if (msg.text && msg.text.trim()) {
          parts.push({ text: msg.text.trim() });
        } else if (parts.length > 0) {
          parts.push({
            text: hasAudioAttachment
              ? 'Listen directly to my spoken audio question (it may be in English, Telugu, Tamil, Hindi, or mixed languages) and respond naturally.'
              : 'Please analyze the attached study material and help me understand it.',
          });
        }
        if (parts.length > 0) {
          rawContents.push({
            role: msg.role === 'assistant' ? ('model' as const) : ('user' as const),
            parts,
          });
        }
      }

      // Merge consecutive same-role turns so Gemini always sees alternating user/model turns
      const contents: Array<{
        role: 'user' | 'model';
        parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }>;
      }> = [];
      for (const turn of rawContents) {
        const lastTurn = contents[contents.length - 1];
        if (lastTurn && lastTurn.role === turn.role) {
          lastTurn.parts.push(...turn.parts);
        } else {
          contents.push({ role: turn.role, parts: [...turn.parts] });
        }
      }

      if (contents.length > 0 && contents[0].role === 'model') {
        contents.unshift({
          role: 'user',
          parts: [{ text: 'Hi Cadence, I am ready to start studying.' }],
        });
      }

      if (isBreakCheckIn || isQuizRequest) {
        const questionCount = isQuizRequest ? 5 : 2;
        const quizPrompt = isBreakCheckIn
          ? 'My Pomodoro focus timer just ended and my break has started. Please send a brief, warm conversational check-in asking how the study session went and give me a 2-question mini-quiz based on what we studied.'
          : 'Please generate a 5-question multiple-choice quiz based on our topic, conversation, or attached notes.';

        if (isBreakCheckIn) {
          if (contents.length > 0 && contents[contents.length - 1].role === 'user') {
            contents[contents.length - 1].parts.push({ text: `\n\n${quizPrompt}` });
          } else {
            contents.push({
              role: 'user',
              parts: [{ text: quizPrompt }],
            });
          }
        } else if (contents.length === 0 || contents[contents.length - 1].role !== 'user') {
          contents.push({
            role: 'user',
            parts: [{ text: quizPrompt }],
          });
        } else {
          contents[contents.length - 1].parts.push({
            text: '\n\n[Generate a 5-question multiple-choice quiz as structured JSON matching the schema, grounded in my topic, conversation, and any attached files/notes.]',
          });
        }

        let parsed: {
          message?: string;
          quiz?: {
            intro?: string;
            questions?: Array<{
              question: string;
              options: string[];
              correctIndex: number;
              explanation: string;
            }>;
          };
        };

        try {
          const response = await generateWithModelFallback((model) =>
            withAbortableTimeout(
              (abortSignal) =>
                ai.models.generateContent({
                  model,
                  contents,
                  config: {
                    systemInstruction,
                    abortSignal,
                    ...(model === MODEL_NAME
                      ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                      : {}),
                    responseMimeType: 'application/json',
                    responseSchema: {
                      type: Type.OBJECT,
                      properties: {
                        message: {
                          type: Type.STRING,
                          description: isQuizRequest
                            ? 'Brief 1-2 sentence encouraging message introducing the 5-question multiple-choice quiz.'
                            : 'Warm conversational Markdown check-in message congratulating the student and asking how the focus block went.',
                        },
                        quiz: {
                          type: Type.OBJECT,
                          properties: {
                            intro: {
                              type: Type.STRING,
                              description: isQuizRequest
                                ? 'Short 1-line quiz topic summary or title.'
                                : 'Brief 1-sentence intro to the 2-question mini-quiz.',
                            },
                            questions: {
                              type: Type.ARRAY,
                              description: `Exactly ${questionCount} multiple-choice questions.`,
                              items: {
                                type: Type.OBJECT,
                                properties: {
                                  question: { type: Type.STRING },
                                  options: {
                                    type: Type.ARRAY,
                                    description: 'Exactly 4 concise answer choices.',
                                    items: { type: Type.STRING },
                                  },
                                  correctIndex: {
                                    type: Type.INTEGER,
                                    description: 'Zero-based index (0 to 3) of the correct option.',
                                  },
                                  explanation: {
                                    type: Type.STRING,
                                    description: 'Brief 1-2 sentence explanation of why the correct option is right.',
                                  },
                                },
                                required: ['question', 'options', 'correctIndex', 'explanation'],
                              },
                            },
                          },
                          required: ['intro', 'questions'],
                        },
                      },
                      required: ['message', 'quiz'],
                    },
                  },
                }),
              isQuizRequest ? 22000 : 20000,
              `${isQuizRequest ? 'Interactive quiz' : 'Break check-in'} (${model})`
            )
          );

          const rawJson = (response.text ?? '{}').trim();
          try {
            parsed = JSON.parse(rawJson);
          } catch {
            parsed = {
              message: isQuizRequest
                ? 'I tried preparing that quiz, but hit a formatting hiccup—let’s try once more!'
                : 'Nice work finishing your focus block! How did the study session feel? Take a breather during your break.',
            };
          }
        } catch (checkInErr: unknown) {
          if (
            (isTransientError(checkInErr) || isQuotaExhaustedError(checkInErr)) &&
            process.env.GEMINI_API_KEY
          ) {
            const liveFallbackInstruction = isQuizRequest
              ? `${systemInstruction}\n\nIMPORTANT OUTPUT FORMAT: Return ONLY raw JSON (no markdown fences) matching {"message":"<short encouraging intro>","quiz":{"intro":"<topic summary>","questions":[{"question":"...","options":["A","B","C","D"],"correctIndex":0,"explanation":"..."}]}} with exactly 5 multiple-choice questions.`
              : systemInstruction;
            const liveReply = await chatViaLiveApiFallback(
              process.env.GEMINI_API_KEY,
              liveFallbackInstruction,
              contents
            );
            const cleanedJson = liveReply
              .replace(/^```(?:json)?\s*/i, '')
              .replace(/```$/i, '')
              .trim();
            try {
              parsed = JSON.parse(cleanedJson) as typeof parsed;
            } catch {
              const jsonMatch = cleanedJson.match(/\{[\s\S]*\}/);
              if (jsonMatch) {
                try {
                  parsed = JSON.parse(jsonMatch[0]) as typeof parsed;
                } catch {
                  parsed = { message: liveReply };
                }
              } else {
                parsed = { message: liveReply };
              }
            }
          } else {
            throw checkInErr;
          }
        }

        const cleanQuiz =
          parsed.quiz &&
          Array.isArray(parsed.quiz.questions) &&
          parsed.quiz.questions.length > 0
            ? {
                intro:
                  parsed.quiz.intro ||
                  (isQuizRequest
                    ? '5-question practice quiz based on your study focus:'
                    : 'Quick 2-question review from your session:'),
                questions: parsed.quiz.questions.slice(0, questionCount).map((q) => {
                  const normalizedOptions = Array.isArray(q.options)
                    ? q.options.slice(0, 4).map((opt) => String(opt).trim() || 'Option')
                    : ['Option A', 'Option B', 'Option C', 'Option D'];
                  while (normalizedOptions.length < 2) {
                    normalizedOptions.push(`Option ${normalizedOptions.length + 1}`);
                  }
                  const rawCorrect = typeof q.correctIndex === 'number' ? Math.floor(q.correctIndex) : 0;
                  const safeCorrect =
                    rawCorrect >= 0 && rawCorrect < normalizedOptions.length ? rawCorrect : 0;
                  return {
                    question: String(q.question || 'Review question'),
                    options: normalizedOptions,
                    correctIndex: safeCorrect,
                    explanation: String(q.explanation || ''),
                  };
                }),
              }
            : undefined;

        res.json({
          text:
            parsed.message ||
            (isQuizRequest
              ? 'Here is a 5-question multiple-choice quiz to test your understanding:'
              : 'Great job completing your focus block! How did your study session feel?'),
          quiz: cleanQuiz,
        });
        return;
      }

      if (contents.length === 0) {
        res.status(400).json({ error: 'Please enter a message or attach study material.' });
        return;
      }

      let replyText = '';
      try {
        const response = await generateWithModelFallback((model) =>
          withAbortableTimeout(
            (abortSignal) =>
              ai.models.generateContent({
                model,
                contents,
                config: {
                  systemInstruction,
                  abortSignal,
                  ...(model === MODEL_NAME
                    ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                    : {}),
                },
              }),
            18000,
            `Chat generation (${model})`
          )
        );
        replyText = response.text || '';
      } catch (primaryErr: unknown) {
        if (
          (isTransientError(primaryErr) || isQuotaExhaustedError(primaryErr)) &&
          process.env.GEMINI_API_KEY
        ) {
          try {
            replyText = await chatViaLiveApiFallback(
              process.env.GEMINI_API_KEY,
              systemInstruction,
              contents
            );
          } catch (liveErr: unknown) {
            const liveMsg = liveErr instanceof Error ? liveErr.message : String(liveErr);
            console.info('[Gemini live fallback unavailable]:', liveMsg.slice(0, 200));
            throw primaryErr;
          }
        } else {
          throw primaryErr;
        }
      }

      res.json({
        text: replyText || 'I received your message—what would you like to explore next?',
      });
    } catch (error: unknown) {
      const { status, userMessage } = formatFriendlyGeminiError(error);
      if (status === 429 || status === 503 || status === 504) {
        console.info(`Gemini chat rate/availability notice (${status}).`);
      } else {
        console.error('Gemini API error:', error);
      }
      res.status(status).json({ error: userMessage });
    }
  });

  app.post('/api/live-turn', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({
          error: 'GEMINI_API_KEY is not configured. Please check the Settings > Secrets panel.',
        });
        return;
      }

      const body = (req.body || {}) as {
        audioBase64?: string;
        mimeType?: string;
        messages?: IncomingMessage[];
        mode?: 'focus' | 'shortBreak' | 'longBreak';
        personality?: TutorPersonality;
        energyLevel?: EnergyLevel;
        activeTopic?: string;
        extractedConcepts?: string[];
        longTermMemory?: MemoryItemPayload[];
        completedPomodoros?: number;
        clientClock?: ClientClockPayload;
      };

      const audioBase64 = typeof body.audioBase64 === 'string' ? body.audioBase64.trim() : '';
      const rawMime = typeof body.mimeType === 'string' ? body.mimeType.trim() : 'audio/webm';
      const mimeType = (rawMime.split(';')[0] || 'audio/webm').toLowerCase();

      if (!audioBase64) {
        res.status(400).json({ error: 'Audio recording is required for Live Talk.' });
        return;
      }

      const decodedAudioBytes = Buffer.from(audioBase64, 'base64').length;
      if (decodedAudioBytes < 100) {
        res.json({
          isSilence: true,
          userTranscript: '',
          reply: '',
          detectedLangCode: 'en',
        });
        return;
      }

      const mode = body.mode || 'focus';
      const personality: TutorPersonality =
        body.personality === 'socratic' ||
        body.personality === 'concise' ||
        body.personality === 'storyteller' ||
        body.personality === 'mimic'
          ? body.personality
          : 'coach';
      const energyLevel: EnergyLevel =
        body.energyLevel === 'energized' || body.energyLevel === 'tired'
          ? body.energyLevel
          : 'normal';
      const activeTopic = typeof body.activeTopic === 'string' ? body.activeTopic : '';
      const extractedConcepts = Array.isArray(body.extractedConcepts)
        ? body.extractedConcepts.slice(0, 8).map(String)
        : [];
      const longTermMemory = Array.isArray(body.longTermMemory) ? body.longTermMemory : [];
      const completedPomodoros =
        typeof body.completedPomodoros === 'number' ? body.completedPomodoros : 0;

      const baseSystemInstruction = buildSystemInstruction(
        mode,
        personality,
        energyLevel,
        activeTopic,
        extractedConcepts,
        completedPomodoros,
        false,
        longTermMemory,
        body.clientClock
      );

      const liveVoiceInstruction = [
        baseSystemInstruction,
        [
          'HANDS-FREE LIVE TALK MODE (CRITICAL):',
          '- You are in a live spoken voice conversation with the student.',
          '- Listen ONLY to the attached audio clip in the latest user turn. Automatically detect and understand ANY language or mixed/code-switched speech (e.g., English, Telugu, Tamil, Hindi, Kannada, Malayalam, Spanish, French, German, Japanese, Korean, Mandarin, Arabic, or code-switched phrases).',
          '- If the latest audio clip is silent, empty, breathing, ambient noise, or contains no intelligible spoken human words, you MUST set isSilence=true, userTranscript="", reply="", detectedLangCode="en". Never invent or echo instructions as userTranscript.',
          '- Otherwise set isSilence=false:',
          '  1) userTranscript: verbatim transcript of what the student actually spoke in the exact language(s) they used (use authentic native script for regional/non-Latin languages where appropriate, or natural code-switching if they mixed languages).',
          '  2) reply: respond warmly, concisely, and naturally as Cadence in the SAME language(s) / mixed style the student spoke (1-2 concise spoken sentences max; avoid Markdown tables, code blocks, or heavy formatting so it sounds great read aloud).',
          '  3) detectedLangCode: primary ISO 639-1 language code of your reply (e.g. "en", "te", "ta", "hi", "kn", "ml", "es", "fr", "de", "ja", "ko", "zh", "pt", "it", "ar") or "multi" if heavily mixed.',
        ].join('\n'),
      ].join('\n\n');

      const priorMessages = Array.isArray(body.messages) ? body.messages.slice(-12) : [];
      const contents: Array<{
        role: 'user' | 'model';
        parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }>;
      }> = [];

      for (const msg of priorMessages) {
        if (!msg?.text?.trim()) continue;
        const role = msg.role === 'assistant' ? ('model' as const) : ('user' as const);
        const last = contents[contents.length - 1];
        if (last && last.role === role) {
          last.parts.push({ text: msg.text });
        } else {
          contents.push({ role, parts: [{ text: msg.text }] });
        }
      }

      if (contents.length > 0 && contents[0].role === 'model') {
        contents.unshift({
          role: 'user',
          parts: [{ text: 'Hi Cadence, I am ready to talk.' }],
        });
      }

      const audioUserParts: Array<
        { text: string } | { inlineData: { mimeType: string; data: string } }
      > = [
        {
          inlineData: {
            mimeType,
            data: audioBase64,
          },
        },
      ];

      if (contents.length > 0 && contents[contents.length - 1].role === 'user') {
        contents[contents.length - 1].parts.push(...audioUserParts);
      } else {
        contents.push({ role: 'user', parts: audioUserParts });
      }

      let parsed: {
        isSilence?: boolean;
        userTranscript?: string;
        reply?: string;
        detectedLangCode?: string;
      } = {};

      try {
        const response = await generateWithModelFallback((model) =>
          withAbortableTimeout(
            (abortSignal) =>
              ai.models.generateContent({
                model,
                contents,
                config: {
                  systemInstruction: liveVoiceInstruction,
                  abortSignal,
                  ...(model === MODEL_NAME
                    ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                    : {}),
                  responseMimeType: 'application/json',
                  responseSchema: {
                    type: Type.OBJECT,
                    properties: {
                      isSilence: { type: Type.BOOLEAN },
                      userTranscript: { type: Type.STRING },
                      reply: { type: Type.STRING },
                      detectedLangCode: { type: Type.STRING },
                    },
                    required: ['isSilence', 'userTranscript', 'reply', 'detectedLangCode'],
                  },
                },
              }),
            16000,
            `Live turn (${model})`
          )
        );
        try {
          parsed = JSON.parse((response.text ?? '{}').trim()) as typeof parsed;
        } catch {
          parsed = {
            isSilence: false,
            userTranscript: 'Spoken message',
            reply: response.text?.trim() || 'Could you repeat that once more?',
            detectedLangCode: 'auto',
          };
        }
      } catch (primaryLiveErr: unknown) {
        if (
          (isTransientError(primaryLiveErr) || isQuotaExhaustedError(primaryLiveErr)) &&
          process.env.GEMINI_API_KEY
        ) {
          const liveAi = new GoogleGenAI({
            apiKey: process.env.GEMINI_API_KEY,
            apiVersion: 'v1beta',
            httpOptions: {
              headers: {
                'User-Agent': 'aistudio-build',
              },
            },
          });
          const txResp = await withAbortableTimeout(
            (abortSignal) =>
              liveAi.models.generateContent({
                model: 'gemini-3.5-transcribe',
                contents: {
                  parts: [
                    {
                      inlineData: {
                        mimeType,
                        data: audioBase64,
                      },
                    },
                    {
                      text: 'Transcribe this spoken audio verbatim in the exact language(s) spoken. Output only the transcript, or [inaudible] if silent or non-speech.',
                    },
                  ],
                },
                config: {
                  abortSignal,
                },
              }),
            12000,
            'Live turn transcription fallback'
          );
          const txText = (txResp.text ?? '').trim();
          if (!txText || /^\[?inaudible\]?$/i.test(txText)) {
            parsed = {
              isSilence: true,
              userTranscript: '',
              reply: '',
              detectedLangCode: 'en',
            };
          } else {
            const liveReply = await chatViaLiveApiFallback(
              process.env.GEMINI_API_KEY,
              `${baseSystemInstruction}\n\nKeep your spoken reply warm, direct, and concise (1-2 short sentences max) in the same language(s) the student spoke.`,
              [
                ...contents.slice(0, -1),
                { role: 'user', parts: [{ text: txText }] },
              ]
            );
            parsed = {
              isSilence: false,
              userTranscript: txText,
              reply: liveReply,
              detectedLangCode: 'auto',
            };
          }
        } else {
          throw primaryLiveErr;
        }
      }

      const userTranscript = (parsed.userTranscript || '').trim();
      const reply = (parsed.reply || '').trim();
      const isSilence = Boolean(parsed.isSilence) || (!userTranscript && !reply);

      res.json({
        isSilence,
        userTranscript: isSilence ? '' : userTranscript,
        reply: isSilence ? '' : reply,
        detectedLangCode: (parsed.detectedLangCode || 'auto').trim().toLowerCase(),
      });
    } catch (error: unknown) {
      const rawErrMsg = error instanceof Error ? error.message : String(error);
      const { status, userMessage } = formatFriendlyGeminiError(error);
      const audioByteLen =
        typeof req.body?.audioBase64 === 'string'
          ? Buffer.from(req.body.audioBase64, 'base64').length
          : 0;
      if (
        status === 400 &&
        !rawErrMsg.includes('API_KEY_INVALID') &&
        (audioByteLen < 4000 || /audio|unable to process|invalid/i.test(rawErrMsg))
      ) {
        console.warn('Live Talk skipped unreadable/short audio clip:', rawErrMsg);
        res.json({
          isSilence: true,
          userTranscript: '',
          reply: '',
          detectedLangCode: 'en',
        });
        return;
      }
      if (status === 429 || status === 503) {
        console.info(`Live Talk rate/availability notice (${status}).`);
      } else {
        console.error('Live Talk API error:', error);
      }
      res.status(status).json({ error: userMessage });
    }
  });

  app.post('/api/extract-memory', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.json({ memories: [] });
        return;
      }

      const userMessage =
        typeof req.body?.userMessage === 'string' ? req.body.userMessage.trim().slice(0, 2000) : '';
      const assistantMessage =
        typeof req.body?.assistantMessage === 'string'
          ? req.body.assistantMessage.trim().slice(0, 2000)
          : '';
      const activeTopic =
        typeof req.body?.activeTopic === 'string' ? req.body.activeTopic.trim().slice(0, 150) : '';

      if (!userMessage) {
        res.json({ memories: [] });
        return;
      }

      const extractionPrompt = [
        'Extract durable, reusable long-term memory facts from this student exchange so Cadence remembers them across future study sessions.',
        'Only extract genuinely useful facts shared by the user across these categories:',
        '- "topic": main subjects or concepts the user is studying',
        '- "weak_area": concepts or skills the user says they find confusing, tricky, or struggle with',
        '- "goal": personal learning goals, projects, or milestones the user mentioned',
        '- "preference": how the user prefers explanations (analogies, visuals, concise, step-by-step, etc.)',
        '- "context": general personal background or role shared by the user',
        'Return at most 4 short, clear facts (under 120 chars each). Return an empty array if nothing durable was shared.',
        activeTopic ? `Declared topic: ${activeTopic}` : '',
        `User message: ${userMessage}`,
        assistantMessage ? `Assistant reply: ${assistantMessage}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      const response = await generateWithModelFallback((model) =>
        withAbortableTimeout(
          (abortSignal) =>
            ai.models.generateContent({
              model,
              contents: extractionPrompt,
              config: {
                abortSignal,
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    memories: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          category: {
                            type: Type.STRING,
                            enum: ['topic', 'weak_area', 'goal', 'preference', 'context'],
                          },
                          content: { type: Type.STRING },
                        },
                        required: ['category', 'content'],
                      },
                    },
                  },
                  required: ['memories'],
                },
              },
            }),
          15000,
          `Memory extraction (${model})`
        )
      );

      const parsed = JSON.parse((response.text || '{}').trim()) as {
        memories?: Array<{ category?: string; content?: string }>;
      };
      const allowedCategories = new Set(['topic', 'weak_area', 'goal', 'preference', 'context']);
      const clean = (Array.isArray(parsed.memories) ? parsed.memories : [])
        .filter(
          (m) =>
            m &&
            typeof m.category === 'string' &&
            allowedCategories.has(m.category) &&
            typeof m.content === 'string' &&
            m.content.trim().length >= 3
        )
        .slice(0, 4)
        .map((m) => ({
          category: m.category as string,
          content: (m.content as string).trim().slice(0, 150),
        }));

      res.json({ memories: clean });
    } catch {
      res.json({ memories: [] });
    }
  });

  app.post('/api/tts', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({ error: 'GEMINI_API_KEY is not configured.' });
        return;
      }

      const rawText = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      const voiceGender = req.body?.voiceGender === 'male' ? 'male' : 'female';
      const langCode = typeof req.body?.langCode === 'string' ? req.body.langCode.trim().toLowerCase() : 'en';
      const sanitizedText = rawText
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/\$\$([\s\S]*?)\$\$/g, ' ')
        .replace(/\$([^$]+)\$/g, '$1')
        .replace(/!\[.*?\]\(.*?\)/g, '')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/^#{1,6}\s+/gm, '')
        .replace(/[*_~>#|]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!sanitizedText) {
        res.status(400).json({ error: 'Text is required for speech synthesis.' });
        return;
      }

      const clippedText = sanitizedText.slice(0, 3500);
      // Strictly map "male" to "Charon" and "female" to "Kore"
      const voiceName = voiceGender === 'male' ? 'Charon' : 'Kore';
      const cacheKey = `${voiceName}:${langCode}:${clippedText}`;

      const cached = getCachedTts(cacheKey);
      if (cached) {
        res.json(cached);
        return;
      }

      const inFlight = ttsInFlightRequests.get(cacheKey);
      if (inFlight) {
        const sharedResult = await inFlight;
        res.json(sharedResult);
        return;
      }

      const basePersona =
        voiceGender === 'male'
          ? 'Warm, clear, calm, natural male study tutor voice'
          : 'Warm, clear, calm, gentle female study tutor voice';

      const langLabelMap: Record<string, string> = {
        te: 'Telugu',
        ta: 'Tamil',
        hi: 'Hindi',
        kn: 'Kannada',
        ml: 'Malayalam',
        es: 'Spanish',
        fr: 'French',
        de: 'German',
        ja: 'Japanese',
        ko: 'Korean',
        zh: 'Mandarin Chinese',
        pt: 'Portuguese',
        it: 'Italian',
        ar: 'Arabic',
        ru: 'Russian',
      };
      const detectedLangName = langLabelMap[langCode];

      const style = detectedLangName
        ? `${basePersona}. Speak ${detectedLangName} naturally with authentic native ${detectedLangName} pronunciation and accent, and pronounce any mixed English or technical terms clearly.`
        : `${basePersona}. Automatically detect the language or mixed languages in the text (English, Telugu, Tamil, Hindi, Kannada, Malayalam, Spanish, French, German, Japanese, Korean, Mandarin, or code-switched speech) and speak every part with authentic native pronunciation and accent.`;

      const apiKey = process.env.GEMINI_API_KEY;
      const ttsAi = new GoogleGenAI({
        apiKey,
        apiVersion: 'v1beta',
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const runTtsRequest = (ttsModel: string) =>
        withAbortableTimeout(
          (abortSignal) =>
            ttsAi.models.generateContent({
              model: ttsModel,
              contents: [
                {
                  role: 'user',
                  parts: [
                    {
                      text: clippedText,
                      speechMetadata: {
                        style,
                      },
                    },
                  ],
                },
              ],
              config: {
                abortSignal,
                responseModalities: ['AUDIO'],
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: { voiceName },
                  },
                },
              },
            }),
          15000,
          `TTS generation (${ttsModel})`
        );

      const generateAudioPromise = (async (): Promise<CachedTtsEntry> => {
        let response;
        let lastErr: unknown = null;

        const modelsToTry = ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'];
        for (const ttsModel of modelsToTry) {
          try {
            response = await runTtsRequest(ttsModel);
            break;
          } catch (err: unknown) {
            lastErr = err;
            if (isQuotaExhaustedError(err) || isTimeoutError(err)) {
              continue;
            }
            if (isTransientError(err)) {
              await new Promise((r) => setTimeout(r, 500));
              try {
                response = await runTtsRequest(ttsModel);
                break;
              } catch (retryErr: unknown) {
                lastErr = retryErr;
                if (!isQuotaExhaustedError(retryErr) && !isTransientError(retryErr)) {
                  throw retryErr;
                }
              }
            } else {
              throw err;
            }
          }
        }

        if (response) {
          const audioPart = response.candidates?.[0]?.content?.parts?.find(
            (part) => Boolean(part.inlineData?.data)
          );
          const base64Audio = audioPart?.inlineData?.data;
          if (base64Audio) {
            const rawMime = (audioPart?.inlineData?.mimeType || 'audio/wav').toLowerCase();
            const rawBuf = Buffer.from(base64Audio, 'base64');
            const hasRiffHeader =
              rawBuf.length >= 4 && rawBuf.subarray(0, 4).toString('ascii') === 'RIFF';
            const isRawPcm =
              !hasRiffHeader && (rawMime.includes('pcm') || rawMime.includes('l16'));
            const rateMatch = /rate=(\d+)/i.exec(rawMime);
            const sampleRate = rateMatch ? Number(rateMatch[1]) || 24000 : 24000;

            const entry: CachedTtsEntry = {
              audioBase64: isRawPcm ? wrapPcmMonoToWavBase64([rawBuf], sampleRate) : base64Audio,
              mimeType: isRawPcm ? 'audio/wav' : audioPart?.inlineData?.mimeType || 'audio/wav',
              voiceName,
            };
            setCachedTts(cacheKey, entry);
            return entry;
          }
        }

        // Fallback to gemini-3.8-live native audio when standard TTS models are quota-limited or unavailable
        try {
          const liveEntry = await synthesizeTtsViaLiveApi(
            apiKey,
            clippedText,
            voiceName,
            style
          );
          setCachedTts(cacheKey, liveEntry);
          return liveEntry;
        } catch (liveErr: unknown) {
          throw lastErr || liveErr;
        }
      })();

      ttsInFlightRequests.set(cacheKey, generateAudioPromise);
      try {
        const entry = await generateAudioPromise;
        res.json(entry);
      } finally {
        ttsInFlightRequests.delete(cacheKey);
      }
    } catch (error) {
      const { status, userMessage } = formatFriendlyGeminiError(error);
      if (status === 429 || status === 503) {
        console.info(`Gemini TTS quota/availability limit (${status}).`);
      } else {
        console.error('Gemini TTS error:', error);
      }
      res.status(status).json({ error: userMessage });
    }
  });

  let imageQuotaCooldownUntil = 0;

  function sanitizeServerSvg(raw: string): string {
    const match = raw.match(/<svg[\s\S]*?<\/svg>/i);
    if (!match) return '';
    let svg = match[0]
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/(?:href|xlink:href)\s*=\s*(?:"(?:https?:|javascript:|vbscript:|data:|\/\/)[^"]*"|'(?:https?:|javascript:|vbscript:|data:|\/\/)[^']*')/gi, '')
      .replace(/javascript\s*:/gi, '')
      .replace(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-f]+;)/gi, '&amp;');

    if (!/\bxmlns\s*=/i.test(svg)) {
      svg = svg.replace(/^<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
    }
    if (!/\bviewBox\s*=/i.test(svg)) {
      svg = svg.replace(/^<svg/i, '<svg viewBox="0 0 800 500"');
    }
    return svg.trim();
  }

  async function generateSvgVisualWithFlash(params: {
    rawPrompt: string;
    expandedPrompt: string;
    activeTopic: string;
    historyContext: string;
    previousSvg: string | null;
    previousImage: { data: string; mimeType: string } | null;
  }): Promise<{ svgContent: string; caption: string }> {
    const isSvgEdit = Boolean(params.previousSvg);
    const isRasterEdit = Boolean(params.previousImage);

    const svgSystemInstruction = [
      'You are an expert educational vector illustrator and SVG diagram designer for Cadence.',
      'Generate a rich, well-proportioned, self-contained inline SVG vector graphic.',
      'OUTPUT FORMAT:',
      '- First line: Caption: <warm 1-sentence caption in the user’s language>',
      '- Immediately followed by the complete <svg viewBox="0 0 800 500" xmlns="http://www.w3.org/2000/svg">...</svg> graphic.',
      'STRICT SVG RULES:',
      '- Root element MUST be <svg viewBox="0 0 800 500" xmlns="http://www.w3.org/2000/svg">.',
      '- Start inside <svg> with a clean crisp white background <rect width="800" height="500" fill="#ffffff"/> (unless the user explicitly asks for a dark or colored background).',
      '- Use explicit SVG presentation attributes (fill, stroke, stroke-width, opacity, font-family="system-ui, -apple-system, \'Segoe UI\', Roboto, \'Noto Sans\', sans-serif", font-size, font-weight, text-anchor) directly on SVG elements. Do NOT use <style>, <script>, <foreignObject>, or external image URLs.',
      '- Never place raw unescaped <, >, or & inside <text> or <tspan> elements (use &lt;, &gt;, ≤, ≥, →, or &amp; instead) so the XML stays strictly valid.',
      '- Use <defs> with clean <linearGradient>, <radialGradient>, and <marker> arrowheads where helpful.',
      '- Keep all shapes and text neatly within x=30..770 and y=30..470 with generous spacing so labels NEVER overlap shapes or clip off edges.',
      '- For study diagrams, biology/anatomy, chemistry, physics schematics, cycles, or architectures: draw detailed, recognizable shapes, color-coded regions, crisp pointer lines/arrows, a clear title near the top, and accurate, legible labels (in the exact language requested by the user, e.g. English, Telugu, Tamil, Hindi, etc.).',
      '- For scenes or illustrations: craft rich layered vector artwork with background sky/backdrop, midground structures, detailed foreground subject, gradients, highlights, and depth.',
      isSvgEdit
        ? '- FOLLOW-UP EDIT: Preserve the existing composition, coordinates, and untouched elements from the provided previous SVG while accurately applying the user’s requested edit.'
        : isRasterEdit
          ? '- FOLLOW-UP EDIT FROM IMAGE: Inspect the attached reference image carefully and recreate its visual structure as a crisp SVG while applying the user’s requested edit.'
          : '',
    ]
      .filter(Boolean)
      .join('\n');

    const textPayload = [
      params.activeTopic ? `Study topic: ${params.activeTopic}` : '',
      params.historyContext ? `Recent chat context:\n${params.historyContext}` : '',
      params.previousSvg ? `Previous SVG to update:\n${params.previousSvg}` : '',
      `Visual description: ${params.expandedPrompt}`,
      `User request: ${params.rawPrompt}`,
    ]
      .filter(Boolean)
      .join('\n\n');

    const contents = params.previousImage
      ? [
          {
            role: 'user' as const,
            parts: [
              {
                inlineData: {
                  mimeType: params.previousImage.mimeType,
                  data: params.previousImage.data,
                },
              },
              { text: textPayload },
            ],
          },
        ]
      : [{ role: 'user' as const, parts: [{ text: textPayload }] }];

    let rawOutput = '';
    try {
      const response = await generateWithModelFallback((model) =>
        withAbortableTimeout(
          (abortSignal) =>
            ai.models.generateContent({
              model,
              contents,
              config: {
                systemInstruction: svgSystemInstruction,
                abortSignal,
                ...(model === MODEL_NAME
                  ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                  : {}),
              },
            }),
          20000,
          `SVG generation (${model})`
        )
      );
      rawOutput = (response.text || '').trim();
    } catch (svgErr: unknown) {
      if (
        !params.previousImage &&
        (isTransientError(svgErr) || isQuotaExhaustedError(svgErr)) &&
        process.env.GEMINI_API_KEY
      ) {
        rawOutput = (
          await chatViaLiveApiFallback(
            process.env.GEMINI_API_KEY,
            svgSystemInstruction,
            contents
          )
        ).trim();
      } else {
        throw svgErr;
      }
    }

    let svgCandidate = rawOutput;
    let caption = isSvgEdit || isRasterEdit
      ? 'Here is your updated visual diagram!'
      : 'Here is a visual diagram I created for you!';

    const captionMatch = rawOutput.match(/^\s*Caption:\s*(.+)$/im);
    if (captionMatch?.[1]?.trim()) {
      caption = captionMatch[1].trim();
    } else {
      try {
        const cleanedJson = rawOutput.replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();
        const parsed = JSON.parse(cleanedJson) as { svg?: string; caption?: string };
        if (typeof parsed.svg === 'string') {
          svgCandidate = parsed.svg;
        }
        if (typeof parsed.caption === 'string' && parsed.caption.trim()) {
          caption = parsed.caption.trim();
        }
      } catch {
        // Direct inline SVG text output
      }
    }

    const sanitized = sanitizeServerSvg(svgCandidate);
    if (!sanitized) {
      throw new Error('Could not build a valid vector visual for that request.');
    }
    return { svgContent: sanitized, caption };
  }

  app.post('/api/generate-image', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(500).json({
          error: 'GEMINI_API_KEY is not configured. Please check the Settings > Secrets panel.',
        });
        return;
      }

      const rawPrompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
      const activeTopic =
        typeof req.body?.activeTopic === 'string' ? req.body.activeTopic.trim().slice(0, 150) : '';
      const previousSvg =
        typeof req.body?.previousSvg === 'string' && req.body.previousSvg.includes('<svg')
          ? sanitizeServerSvg(req.body.previousSvg)
          : null;
      const previousImage =
        req.body?.previousImage &&
        typeof req.body.previousImage.data === 'string' &&
        req.body.previousImage.data.trim()
          ? {
              data: req.body.previousImage.data.trim(),
              mimeType:
                typeof req.body.previousImage.mimeType === 'string' &&
                req.body.previousImage.mimeType.startsWith('image/')
                  ? req.body.previousImage.mimeType
                  : 'image/png',
            }
          : null;
      const history = Array.isArray(req.body?.history)
        ? (req.body.history as Array<{ role?: string; text?: string }>)
            .filter((m) => m && typeof m.text === 'string' && m.text.trim())
            .slice(-6)
        : [];

      if (!rawPrompt) {
        res.status(400).json({ error: 'Please describe the image or edit you want.' });
        return;
      }

      const isEdit = Boolean(previousImage || previousSvg);
      const historyContext = history
        .map((m) => `${m.role === 'assistant' ? 'Cadence' : 'Student'}: ${String(m.text).slice(0, 200)}`)
        .join('\n');

      // Conversational follow-up edit directly on an existing SVG visual
      if (previousSvg) {
        const svgResult = await generateSvgVisualWithFlash({
          rawPrompt,
          expandedPrompt: rawPrompt,
          activeTopic,
          historyContext,
          previousSvg,
          previousImage: null,
        });
        res.json({
          svgContent: svgResult.svgContent,
          mimeType: 'image/svg+xml',
          text: svgResult.caption,
          expandedPrompt: rawPrompt,
          isSvgFallback: true,
        });
        return;
      }

      // Step 1: Silently expand user's raw request with Gemini Flash into a crisp, unambiguous visual prompt
      const expansionInstruction = isEdit
        ? [
            'You are a visual prompt engineer refining a follow-up image edit request for an educational study app.',
            'Transform the user’s short edit instruction into a single clear, unambiguous editing prompt for an image editing model that will receive the previous image alongside your prompt.',
            'Rules:',
            '- Keep all existing accurate diagram parts, composition, crispness, and readable labels intact unless the user asks to change or remove them.',
            '- Explicitly specify every requested visual change (colors, added/edited labels, arrows, background, contrast, layout adjustments).',
            '- Provide a warm 1-sentence caption confirming the update in the user’s language.',
          ].join('\n')
        : [
            'You are a visual prompt engineer for Cadence, an AI study companion.',
            'Silently expand the user’s raw image request into a detailed, unambiguous, generation-ready prompt.',
            'Rules:',
            '- If the request is educational (a scientific diagram, biology cell/organ/cycle, physics schematic, math graph, engineering workflow, historical map, anatomy chart, or labeled infographic): specify a clean pure white background (#FFFFFF), crisp high-contrast vector-style illustration lines, clear visual hierarchy, clean spacing, distinct color-coded sections, and accurate, clearly legible sans-serif labels spelling key terms correctly.',
            '- If the request is creative (illustration, scene, artwork, metaphor, portrait, study vibe): specify rich composition, focal subject details, harmonious color palette, lighting, depth, and cohesive art style.',
            '- Provide a warm 1-sentence conversational caption introducing the visual in the user’s language.',
          ].join('\n');

      const expansionInput = [
        activeTopic ? `Current study topic: ${activeTopic}` : '',
        historyContext ? `Recent conversation:\n${historyContext}` : '',
        `User request: ${rawPrompt}`,
      ]
        .filter(Boolean)
        .join('\n\n');

      let expandedPrompt = isEdit
        ? `Edit the provided image cleanly according to this instruction while preserving existing structure, clarity, and legible labels: ${rawPrompt}`
        : `${rawPrompt}. High-resolution, crisp clean composition, legible accurate labels if a study diagram on a clean white background, or rich composition and balanced lighting if creative.`;
      let caption = isEdit
        ? 'Here is your updated visual!'
        : 'Here is a visual I created for you!';

      if (Date.now() >= imageQuotaCooldownUntil) {
        try {
          const expRes = await withAbortableTimeout(
            (abortSignal) =>
              ai.models.generateContent({
                model: FALLBACK_MODEL_NAME,
                contents: expansionInput,
                config: {
                  abortSignal,
                  systemInstruction: expansionInstruction,
                  responseMimeType: 'application/json',
                  responseSchema: {
                    type: Type.OBJECT,
                    properties: {
                      expandedPrompt: { type: Type.STRING },
                      visualType: { type: Type.STRING, enum: ['diagram', 'creative'] },
                      caption: { type: Type.STRING },
                    },
                    required: ['expandedPrompt', 'visualType', 'caption'],
                  },
                },
              }),
            7000,
            'Image prompt expansion'
          );
          const parsedExp = JSON.parse((expRes.text || '{}').trim()) as {
            expandedPrompt?: string;
            caption?: string;
          };
          if (parsedExp.expandedPrompt?.trim()) {
            expandedPrompt = parsedExp.expandedPrompt.trim();
          }
          if (parsedExp.caption?.trim()) {
            caption = parsedExp.caption.trim();
          }
        } catch {
          // Fall back cleanly to structured prompt template without extra quota burn
        }
      }

      // Step 2: First attempt Gemini native image models (Nano Banana 2.1 -> Flash Image)
      const imageContents = previousImage
        ? {
            parts: [
              {
                inlineData: {
                  mimeType: previousImage.mimeType,
                  data: previousImage.data,
                },
              },
              {
                text: expandedPrompt,
              },
            ],
          }
        : {
            parts: [
              {
                text: expandedPrompt,
              },
            ],
          };

      const imageModels: Array<{ model: string; includeImageSize: boolean }> = [
        { model: 'gemini-nano-banana-2.1', includeImageSize: true },
        { model: 'gemini-3.1-flash-lite-image', includeImageSize: false },
      ];

      let imageResponse;
      let lastImageErr: unknown = null;

      if (Date.now() >= imageQuotaCooldownUntil) {
        for (const candidate of imageModels) {
          try {
            imageResponse = await withAbortableTimeout(
              (abortSignal) =>
                ai.models.generateContent({
                  model: candidate.model,
                  contents: imageContents,
                  config: {
                    abortSignal,
                    imageConfig: candidate.includeImageSize
                      ? { aspectRatio: '4:3', imageSize: '1K' }
                      : { aspectRatio: '4:3' },
                  },
                }),
              11000,
              `Image generation (${candidate.model})`
            );
            break;
          } catch (err: unknown) {
            lastImageErr = err;
            const errStatus = (err as { status?: unknown })?.status;
            if (isQuotaExhaustedError(err) || errStatus === 403 || errStatus === 404 || errStatus === 400) {
              break;
            }
          }
        }
      }

      let imageBase64 = '';
      let imageMimeType = 'image/png';

      if (imageResponse) {
        for (const part of imageResponse.candidates?.[0]?.content?.parts ?? []) {
          if (part.inlineData?.data && !imageBase64) {
            imageBase64 = part.inlineData.data;
            imageMimeType = part.inlineData.mimeType || 'image/png';
          }
        }
      }

      if (imageBase64) {
        imageQuotaCooldownUntil = 0;
        res.json({
          imageBase64,
          mimeType: imageMimeType,
          text: caption,
          expandedPrompt,
        });
        return;
      }

      // Check for genuine API key configuration errors before falling back to SVG
      if (lastImageErr) {
        const { status, userMessage } = formatFriendlyGeminiError(lastImageErr);
        const rawErrStr = lastImageErr instanceof Error ? lastImageErr.message : String(lastImageErr);
        if (rawErrStr.includes('API_KEY_INVALID')) {
          res.status(status).json({ error: userMessage });
          return;
        }
        if (
          status === 429 ||
          status === 403 ||
          status === 404 ||
          isQuotaExhaustedError(lastImageErr) ||
          isTransientError(lastImageErr)
        ) {
          imageQuotaCooldownUntil = Date.now() + 180_000;
        }
      }

      // Step 3: Seamless Gemini Flash inline SVG vector graphic fallback (zero quota error banners)
      console.info('Native image model unavailable/quota-limited; generating inline SVG visual via Gemini Flash.');
      const svgResult = await generateSvgVisualWithFlash({
        rawPrompt,
        expandedPrompt,
        activeTopic,
        historyContext,
        previousSvg: null,
        previousImage,
      });

      res.json({
        svgContent: svgResult.svgContent,
        mimeType: 'image/svg+xml',
        text: svgResult.caption || caption,
        expandedPrompt,
        isSvgFallback: true,
      });
    } catch (error: unknown) {
      const { status, userMessage } = formatFriendlyGeminiError(error);
      if (status === 429 || status === 503) {
        console.info(`Visual generation rate/availability notice (${status}).`);
      } else {
        console.error('Image generation error:', error);
      }
      res.status(status).json({ error: userMessage });
    }
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(
      express.static(distDir, {
        maxAge: '1y',
        immutable: true,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  const httpServer = http.createServer(app);
  const liveWss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (request, socket, head) => {
    const urlPath = (request.url || '').split('?')[0];
    if (urlPath === '/api/live-ws') {
      liveWss.handleUpgrade(request, socket, head, (ws) => {
        liveWss.emit('connection', ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  liveWss.on('connection', (clientWs: WebSocket) => {
    let liveSession: Awaited<ReturnType<GoogleGenAI['live']['connect']>> | null = null;
    let connectTimeoutId: ReturnType<typeof setTimeout> | null = null;
    let isConnecting = false;
    let isClosed = false;
    const pendingAudioChunks: string[] = [];

    const closeAll = () => {
      if (isClosed) return;
      isClosed = true;
      if (connectTimeoutId) {
        clearTimeout(connectTimeoutId);
        connectTimeoutId = null;
      }
      pendingAudioChunks.length = 0;
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // Ignore close errors
        }
        liveSession = null;
      }
    };

    const sendJson = (payload: Record<string, unknown>) => {
      if (!isClosed && clientWs.readyState === clientWs.OPEN) {
        try {
          clientWs.send(JSON.stringify(payload));
        } catch {
          // Ignore send errors on closing socket
        }
      }
    };

    clientWs.on('message', (rawData) => {
      if (isClosed) return;
      let msg: {
        type?: string;
        data?: string;
        voiceGender?: 'male' | 'female';
        mode?: 'focus' | 'shortBreak' | 'longBreak';
        personality?: TutorPersonality;
        energyLevel?: EnergyLevel;
        activeTopic?: string;
        extractedConcepts?: string[];
        longTermMemory?: MemoryItemPayload[];
        completedPomodoros?: number;
        clientClock?: ClientClockPayload;
        messages?: IncomingMessage[];
      };
      try {
        msg = JSON.parse(rawData.toString()) as typeof msg;
      } catch {
        return;
      }

      if (msg.type === 'audio' && typeof msg.data === 'string' && msg.data.length > 0) {
        if (liveSession) {
          try {
            liveSession.sendRealtimeInput({
              audio: { data: msg.data, mimeType: 'audio/pcm;rate=16000' },
            });
          } catch {
            // Ignore write errors on closed session
          }
        } else if (isConnecting) {
          if (pendingAudioChunks.length < 50) {
            pendingAudioChunks.push(msg.data);
          }
        }
        return;
      }

      if (msg.type === 'stop') {
        closeAll();
        return;
      }

      if (msg.type === 'start' && !liveSession && !isConnecting) {
        const apiKey = process.env.GEMINI_API_KEY;
        if (!apiKey) {
          sendJson({ type: 'error', error: 'GEMINI_API_KEY is not configured.' });
          closeAll();
          return;
        }

        isConnecting = true;
        const voiceName = msg.voiceGender === 'male' ? 'Charon' : 'Kore';
        const mode = msg.mode || 'focus';
        const personality: TutorPersonality =
          msg.personality === 'socratic' ||
          msg.personality === 'concise' ||
          msg.personality === 'storyteller' ||
          msg.personality === 'mimic'
            ? msg.personality
            : 'coach';
        const energyLevel: EnergyLevel =
          msg.energyLevel === 'energized' || msg.energyLevel === 'tired'
            ? msg.energyLevel
            : 'normal';
        const activeTopic = typeof msg.activeTopic === 'string' ? msg.activeTopic : '';
        const extractedConcepts = Array.isArray(msg.extractedConcepts)
          ? msg.extractedConcepts.slice(0, 8).map(String)
          : [];
        const longTermMemory = Array.isArray(msg.longTermMemory) ? msg.longTermMemory : [];
        const completedPomodoros =
          typeof msg.completedPomodoros === 'number' ? msg.completedPomodoros : 0;

        const baseSystemInstruction = buildSystemInstruction(
          mode,
          personality,
          energyLevel,
          activeTopic,
          extractedConcepts,
          completedPomodoros,
          false,
          longTermMemory,
          msg.clientClock
        );

        const recentHistory = Array.isArray(msg.messages)
          ? msg.messages
              .filter((m) => m && typeof m.text === 'string' && m.text.trim())
              .slice(-8)
              .map(
                (m) =>
                  `${m.role === 'assistant' ? 'Cadence' : 'Student'}: ${m.text
                    .trim()
                    .slice(0, 220)}`
              )
              .join('\n')
          : '';

        const liveStreamInstruction = [
          baseSystemInstruction,
          recentHistory ? `RECENT CONVERSATION CONTEXT:\n${recentHistory}` : '',
          [
            'REAL-TIME LIVE TALK VOICE RULES (CRITICAL):',
            '- You are in a live real-time spoken voice call with the student.',
            '- Keep every spoken response concise and natural: 1-2 short sentences max (under 35 words) so conversation feels instantaneous.',
            '- Automatically detect and respond in the exact language(s) or mixed/code-switched style the student speaks (English, Telugu, Tamil, Hindi, Kannada, Malayalam, Spanish, French, etc.).',
            '- Never read Markdown syntax, bullet symbols, or emojis aloud; speak cleanly and warmly.',
          ].join('\n'),
        ]
          .filter(Boolean)
          .join('\n\n');

        const liveAi = new GoogleGenAI({
          apiKey,
          apiVersion: 'v1beta',
          httpOptions: {
            headers: {
              'User-Agent': 'aistudio-build',
            },
          },
        });

        connectTimeoutId = setTimeout(() => {
          connectTimeoutId = null;
          if (isConnecting && !isClosed && !liveSession) {
            isConnecting = false;
            sendJson({
              type: 'error',
              error: 'Live voice connection timed out. Switching to voice turn fallback.',
            });
            closeAll();
          }
        }, 12000);

        liveAi.live
          .connect({
            model: 'gemini-3.8-live',
            config: {
              responseModalities: [Modality.AUDIO],
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName },
                },
              },
              systemInstruction: liveStreamInstruction,
            },
            callbacks: {
              onmessage: (message: LiveServerMessage) => {
                if (isClosed) return;
                const content = message.serverContent;
                if (content?.inputTranscription?.text) {
                  sendJson({
                    type: 'inputTranscript',
                    text: content.inputTranscription.text,
                  });
                }
                if (content?.outputTranscription?.text) {
                  sendJson({
                    type: 'outputTranscript',
                    text: content.outputTranscription.text,
                  });
                }
                for (const part of content?.modelTurn?.parts ?? []) {
                  if (part.inlineData?.data) {
                    sendJson({
                      type: 'audio',
                      data: part.inlineData.data,
                    });
                  }
                }
                if (content?.interrupted) {
                  sendJson({ type: 'interrupted' });
                }
                if (content?.turnComplete) {
                  sendJson({ type: 'turnComplete' });
                }
              },
              onerror: (errEvent: unknown) => {
                const errMsg =
                  errEvent instanceof Error
                    ? errEvent.message
                    : typeof (errEvent as { message?: unknown })?.message === 'string'
                      ? String((errEvent as { message: string }).message)
                      : 'Live voice stream encountered an error.';
                sendJson({ type: 'error', error: errMsg });
              },
              onclose: () => {
                if (!isClosed) {
                  sendJson({ type: 'closed' });
                  closeAll();
                }
              },
            },
          })
          .then((session) => {
            if (connectTimeoutId) {
              clearTimeout(connectTimeoutId);
              connectTimeoutId = null;
            }
            isConnecting = false;
            if (isClosed || clientWs.readyState !== clientWs.OPEN) {
              try {
                session.close();
              } catch {
                // Ignore close error
              }
              return;
            }
            liveSession = session;
            sendJson({ type: 'ready' });
            while (pendingAudioChunks.length > 0 && liveSession && !isClosed) {
              const chunk = pendingAudioChunks.shift();
              if (chunk) {
                try {
                  liveSession.sendRealtimeInput({
                    audio: { data: chunk, mimeType: 'audio/pcm;rate=16000' },
                  });
                } catch {
                  break;
                }
              }
            }
          })
          .catch((err: unknown) => {
            if (connectTimeoutId) {
              clearTimeout(connectTimeoutId);
              connectTimeoutId = null;
            }
            isConnecting = false;
            const { userMessage } = formatFriendlyGeminiError(err);
            sendJson({ type: 'error', error: userMessage });
            closeAll();
          });
      }
    });

    clientWs.on('close', closeAll);
    clientWs.on('error', closeAll);
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Cadence server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
