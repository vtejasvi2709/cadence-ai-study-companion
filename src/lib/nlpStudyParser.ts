import type { ChatMessage, EnergyLevel, TutorPersonality, VoiceGender } from '../types/study';

export interface NaturalStudyIntent {
  detectedTopic?: string;
  personality?: TutorPersonality;
  voiceGender?: VoiceGender;
  energyLevel?: EnergyLevel;
  timerAction?:
    | 'start'
    | 'pause'
    | 'reset'
    | 'focus'
    | 'shortBreak'
    | 'longBreak'
    | 'enableDemo'
    | 'disableDemo';
  requestQuiz?: boolean;
  needsWebSearch?: boolean;
}

const STOP_WORDS = new Set([
  'a', 'about', 'above', 'after', 'again', 'against', 'all', 'am', 'an', 'and',
  'any', 'are', 'as', 'at', 'be', 'because', 'been', 'before', 'being', 'below',
  'between', 'both', 'but', 'by', 'can', 'could', 'did', 'do', 'does', 'doing',
  'down', 'during', 'each', 'few', 'for', 'from', 'further', 'had', 'has', 'have',
  'having', 'he', 'her', 'here', 'hers', 'herself', 'him', 'himself', 'his', 'how',
  'i', 'if', 'in', 'into', 'is', 'it', 'its', 'itself', 'just', 'let', 'like',
  'make', 'me', 'more', 'most', 'my', 'myself', 'no', 'nor', 'not', 'now', 'of',
  'off', 'on', 'once', 'only', 'or', 'other', 'ought', 'our', 'ours', 'out',
  'over', 'own', 'please', 'same', 'she', 'should', 'so', 'some', 'such', 'than',
  'that', 'the', 'their', 'theirs', 'them', 'themselves', 'then', 'there', 'these',
  'they', 'this', 'those', 'through', 'to', 'too', 'under', 'until', 'up', 'very',
  'want', 'was', 'we', 'were', 'what', 'when', 'where', 'which', 'while', 'who',
  'whom', 'why', 'will', 'with', 'would', 'you', 'your', 'yours', 'yourself',
  'cadence', 'study', 'studying', 'learn', 'learning', 'explain', 'help', 'understand',
  'question', 'questions', 'focus', 'mode', 'block', 'session', 'ready', 'quick',
  'example', 'examples', 'basically', 'really', 'actually', 'using', 'used', 'also',
  'means', 'step', 'steps', 'concept', 'concepts', 'topic', 'notes', 'slides',
]);

export function parseNaturalStudyIntent(input: string): NaturalStudyIntent {
  const trimmed = input.trim();
  if (!trimmed) return {};

  const lower = trimmed.toLowerCase();
  const intent: NaturalStudyIntent = {};

  // 1. Timer control intents via natural language
  if (/\b(enable|turn on|activate|use)\s+(quick\s+)?demo(\s+mode)?\b/.test(lower)) {
    intent.timerAction = 'enableDemo';
  } else if (/\b(disable|turn off|exit)\s+(quick\s+)?demo(\s+mode)?\b/.test(lower)) {
    intent.timerAction = 'disableDemo';
  } else if (/\b(pause|stop)\s+(the\s+)?(timer|pomodoro|clock)\b/.test(lower)) {
    intent.timerAction = 'pause';
  } else if (/\b(reset|restart)\s+(the\s+)?(timer|pomodoro|clock)\b/.test(lower)) {
    intent.timerAction = 'reset';
  } else if (/\b(start|begin|resume)\s+(a\s+|the\s+)?(long\s+break)\b/.test(lower)) {
    intent.timerAction = 'longBreak';
  } else if (/\b(start|begin|take|switch to)\s+(a\s+|the\s+)?(short\s+break|break)\b/.test(lower)) {
    intent.timerAction = 'shortBreak';
  } else if (/\b(start|begin|resume)\s+(a\s+|the\s+)?(focus|study\s+)?(timer|pomodoro|session|focus)\b/.test(lower)) {
    intent.timerAction = 'start';
  }

  // 2. Topic extraction from natural phrasing
  const topicPatterns = [
    /(?:i am|i'm|im|we are|we're)\s+(?:studying|reviewing|learning|working on|practicing)\s+([^.!?\n,;]+)/i,
    /(?:my|our)\s+(?:study\s+)?topic\s+(?:is|today is)\s+([^.!?\n,;]+)/i,
    /(?:let's|lets)\s+(?:study|review|focus on|work on)\s+([^.!?\n,;]+)/i,
  ];

  for (const regex of topicPatterns) {
    const match = trimmed.match(regex);
    if (match && match[1]) {
      const candidate = match[1]
        .replace(/\b(right now|today|tonight|this morning|please)\b/gi, '')
        .trim();
      if (candidate.length >= 2 && candidate.length <= 80) {
        intent.detectedTopic = candidate.charAt(0).toUpperCase() + candidate.slice(1);
        break;
      }
    }
  }

  // 3. On-demand quiz intent
  if (
    /\b(quiz me|test me|give me a (?:quick |mini |practice |short |5-question )?quiz|make (?:me )?a quiz|create (?:me )?a quiz|generate (?:me )?a quiz|practice quiz|multiple[- ]choice quiz|ask me (?:some |a few |5 |five |a couple |2 )?quiz questions)\b/.test(
      lower
    )
  ) {
    intent.requestQuiz = true;
  }

  // 4. Tutor personality switching intent
  if (/\b(mimic|mirror|match my (style|tone|vibe)|talk like me)\b/.test(lower)) {
    intent.personality = 'mimic';
  } else if (/\b(socratic|guide me with questions|ask me guiding questions)\b/.test(lower)) {
    intent.personality = 'socratic';
  } else if (/\b(be concise|concise mode|short answers|bullet points only)\b/.test(lower)) {
    intent.personality = 'concise';
  } else if (/\b(storyteller|eli5|like i'm 5|like i am 5|use analogies)\b/.test(lower)) {
    intent.personality = 'storyteller';
  } else if (/\b(warm coach|coach mode|encouraging mode)\b/.test(lower)) {
    intent.personality = 'coach';
  }

  // 6. Subtle energy/fatigue detection from phrasing
  if (
    /\b(exhausted|so tired|burned out|burnt out|overwhelmed|stressed out|brain fried|sleepy|fatigue|fatigued)\b/.test(
      lower
    )
  ) {
    intent.energyLevel = 'tired';
  } else if (/\b(super energized|feeling pumped|fired up|locked in|full of energy)\b/.test(lower)) {
    intent.energyLevel = 'energized';
  }

  return intent;
}

export interface ImageIntentDetection {
  isImageRequest: boolean;
  mode: 'generate' | 'edit';
}

export function detectImageGenerationIntent(
  input: string,
  hasEditableImage: boolean
): ImageIntentDetection {
  const trimmed = input.trim();
  if (!trimmed) return { isImageRequest: false, mode: 'generate' };

  const lower = trimmed.toLowerCase();

  // Never hijack explicit text/mermaid flowchart explanations, quiz prompts, or diagram review/grading requests
  if (
    /\b(mermaid|markdown|code\s+block|explain\s+in\s+text|text\s+only|quiz|test\s+me)\b/.test(lower) ||
    /\b(explain|grade|review|check|analyze|analyse|critique|evaluate|feedback)\b.*\b(diagram|drawing|sketch|chart|flowchart|canvas|image|work|solution)\b/.test(
      lower
    ) ||
    /\b(diagram|drawing|sketch|canvas)\b.*\b(explain|grade|review|check|correct|feedback|right|wrong)\b/.test(
      lower
    )
  ) {
    return { isImageRequest: false, mode: 'generate' };
  }

  // Follow-up conversational edits when a generated image (or attached image) is already in context
  if (hasEditableImage) {
    const explicitEditPattern =
      /\b(edit|modify|update|adjust|tweak|refine|recolor|colorize|highlight|annotate|label\s+it|label\s+(?:the\s+)?parts?|labels?\s+in\s+|translate\s+(?:the\s+)?labels?|add\s+labels?|remove\s+labels?|color\s+the\s+|change\s+(?:the\s+)?(?:color|colors|background|bg|text|labels?|arrows?|lines?|style|theme|font|title|border|size)|make\s+(?:it|the\s+(?:background|image|diagram|picture|drawing|illustration|labels?|colors?|lines?))|turn\s+(?:it|the\s+\w+)\s+(?:into|to)|brighten|darken|zoom\s+in|zoom\s+out|crop|replace|swap|erase|remove\s+the|delete\s+the|put\s+.+\s+on|redraw|regenerate)\b/;
    if (explicitEditPattern.test(lower)) {
      return { isImageRequest: true, mode: 'edit' };
    }
  }

  // Direct generation / drawing / diagramming / illustration requests
  const hasVisualVerb =
    /\b(generate|create|make|draw|sketch|paint|render|design|illustrate|visualize|produce|show\s+me)\b/.test(
      lower
    );
  const hasVisualNoun =
    /\b(image|picture|photo|artwork|illustration|drawing|sketch|infographic|poster|visual|anatomy\s+diagram|cell\s+diagram|labeled\s+diagram|biological\s+diagram|schematic|diagram|portrait|scene)\b/.test(
      lower
    );

  // Exclude idiomatic non-visual phrases like "draw a conclusion", "flowchart"
  const isNonImageIdiom =
    /\b(draw\s+(?:a\s+)?conclusion|draw\s+attention|sketch\s+out\s+an?\s+(?:outline|plan|essay)|visual\s+flowchart)\b/.test(
      lower
    );

  if (!isNonImageIdiom && hasVisualVerb && hasVisualNoun) {
    return { isImageRequest: true, mode: 'generate' };
  }

  if (
    !isNonImageIdiom &&
    /\b(draw|sketch|paint|illustrate)\s+(?:me\s+)?(?:a|an|the)\s+[a-z0-9]/i.test(lower) &&
    !/\b(flowchart|outline|summary|essay|paragraph)\b/.test(lower)
  ) {
    return { isImageRequest: true, mode: 'generate' };
  }

  if (
    !isNonImageIdiom &&
    /\b(labeled\s+diagram\s+of|anatomy\s+diagram\s+of|image\s+of|picture\s+of|illustration\s+of|diagram\s+of)\b/.test(
      lower
    ) &&
    !/\b(explain|walk\s+me\s+through|describe\s+in\s+words|flowchart)\b/.test(lower)
  ) {
    return { isImageRequest: true, mode: 'generate' };
  }

  return { isImageRequest: false, mode: 'generate' };
}

export function extractKeyConcepts(messages: ChatMessage[], limit = 6): string[] {
  if (!messages || messages.length === 0) return [];

  const scores = new Map<string, number>();
  const displayForms = new Map<string, string>();

  const recentMessages = messages.slice(-14);
  recentMessages.forEach((msg, idx) => {
    if (msg.isNudge) return;
    const recencyWeight = 1 + idx * 0.15;
    const cleanText = msg.text
      .slice(0, 4000)
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/[`*_#>\[\]()$]/g, ' ');

    const properPhrases = cleanText.match(/\b[A-Z][a-zA-Z0-9']+(?:\s+[A-Z][a-zA-Z0-9']+){1,2}\b/g) || [];
    for (const phrase of properPhrases) {
      const key = phrase.toLowerCase();
      if (key.length < 4 || key.length > 40) continue;
      const firstWord = key.split(/\s+/)[0];
      if (STOP_WORDS.has(firstWord)) continue;
      scores.set(key, (scores.get(key) || 0) + 2.4 * recencyWeight);
      if (!displayForms.has(key)) displayForms.set(key, phrase);
    }

    const words = cleanText.match(/\b[a-zA-Z][a-zA-Z0-9'-]{2,24}\b/g) || [];
    for (const rawWord of words) {
      const lower = rawWord.toLowerCase();
      if (STOP_WORDS.has(lower)) continue;
      if (/^\d+$/.test(lower)) continue;
      const boost = /^[A-Z]/.test(rawWord) ? 1.3 : 1.0;
      scores.set(lower, (scores.get(lower) || 0) + boost * recencyWeight);
      if (!displayForms.has(lower)) {
        displayForms.set(lower, rawWord.toLowerCase() === rawWord ? lower : rawWord);
      }
    }
  });

  const sorted = Array.from(scores.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([key]) => displayForms.get(key) || key);

  const selected: string[] = [];
  for (const term of sorted) {
    const termLower = term.toLowerCase();
    const isCovered = selected.some(
      (existing) =>
        existing.toLowerCase().includes(termLower) ||
        termLower.includes(existing.toLowerCase())
    );
    if (!isCovered) {
      selected.push(term.charAt(0).toUpperCase() + term.slice(1));
    }
    if (selected.length >= limit) break;
  }

  return selected;
}
