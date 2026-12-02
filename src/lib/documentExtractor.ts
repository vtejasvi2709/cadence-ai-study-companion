export type StudyAttachmentKind = 'image' | 'pdf' | 'audio' | 'docx' | 'pptx' | 'text';

const MAX_EXTRACTED_TEXT_CHARS = 120_000;

export function getFileBadgeLabel(name: string, kind: StudyAttachmentKind): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('.docx')) return 'DOCX';
  if (lower.endsWith('.doc')) return 'DOC';
  if (lower.endsWith('.pptx')) return 'PPTX';
  if (lower.endsWith('.ppt')) return 'PPT';
  if (lower.endsWith('.md')) return 'MD';
  if (lower.endsWith('.txt')) return 'TXT';
  return kind.toUpperCase();
}

export function classifyStudyFile(file: File): {
  kind: StudyAttachmentKind;
  mimeType: string;
} | null {
  const rawMime = (file.type || '').toLowerCase();
  const mime = rawMime.split(';')[0].trim();
  const lowerName = file.name.toLowerCase();

  if (mime.startsWith('image/')) {
    return { kind: 'image', mimeType: mime };
  }
  if (mime === 'application/pdf' || lowerName.endsWith('.pdf')) {
    return { kind: 'pdf', mimeType: 'application/pdf' };
  }
  if (mime.startsWith('audio/')) {
    const normalizedAudioMime =
      mime === 'audio/x-m4a' || mime === 'audio/m4a'
        ? 'audio/mp4'
        : mime === 'audio/x-wav' || mime === 'audio/wave'
          ? 'audio/wav'
          : mime;
    return { kind: 'audio', mimeType: normalizedAudioMime };
  }
  if (
    lowerName.endsWith('.mp3') ||
    lowerName.endsWith('.wav') ||
    lowerName.endsWith('.m4a') ||
    lowerName.endsWith('.aac') ||
    lowerName.endsWith('.ogg') ||
    lowerName.endsWith('.flac')
  ) {
    const inferredMime = lowerName.endsWith('.mp3')
      ? 'audio/mpeg'
      : lowerName.endsWith('.wav')
        ? 'audio/wav'
        : lowerName.endsWith('.m4a')
          ? 'audio/mp4'
          : lowerName.endsWith('.aac')
            ? 'audio/aac'
            : lowerName.endsWith('.ogg')
              ? 'audio/ogg'
              : 'audio/flac';
    return { kind: 'audio', mimeType: inferredMime };
  }
  if (
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    mime === 'application/msword' ||
    lowerName.endsWith('.docx') ||
    lowerName.endsWith('.doc')
  ) {
    return {
      kind: 'docx',
      mimeType:
        mime ||
        (lowerName.endsWith('.doc')
          ? 'application/msword'
          : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
    };
  }
  if (
    mime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' ||
    mime === 'application/vnd.ms-powerpoint' ||
    lowerName.endsWith('.pptx') ||
    lowerName.endsWith('.ppt')
  ) {
    return {
      kind: 'pptx',
      mimeType:
        mime ||
        (lowerName.endsWith('.ppt')
          ? 'application/vnd.ms-powerpoint'
          : 'application/vnd.openxmlformats-officedocument.presentationml.presentation'),
    };
  }
  if (
    mime === 'text/plain' ||
    mime === 'text/markdown' ||
    lowerName.endsWith('.txt') ||
    lowerName.endsWith('.md')
  ) {
    return {
      kind: 'text',
      mimeType: mime || (lowerName.endsWith('.md') ? 'text/markdown' : 'text/plain'),
    };
  }

  return null;
}

function isZipHeader(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function extractXmlSlideText(xmlString: string): string {
  if (typeof DOMParser !== 'undefined') {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(xmlString, 'application/xml');
      const hasParseError = doc.getElementsByTagName('parsererror').length > 0;
      if (!hasParseError) {
        const paragraphs = Array.from(doc.getElementsByTagNameNS('*', 'p'));
        if (paragraphs.length > 0) {
          const lines = paragraphs
            .map((p) => {
              const runs = Array.from(p.getElementsByTagNameNS('*', 't'));
              const line =
                runs.length > 0
                  ? runs.map((r) => r.textContent || '').join('')
                  : p.textContent || '';
              return line.replace(/\s+/g, ' ').trim();
            })
            .filter(Boolean);
          if (lines.length > 0) {
            return lines.join('\n');
          }
        }
        const allTextRuns = Array.from(doc.getElementsByTagNameNS('*', 't'))
          .map((t) => (t.textContent || '').trim())
          .filter(Boolean);
        if (allTextRuns.length > 0) {
          return allTextRuns.join(' ');
        }
      }
    } catch {
      // Fall back to clean tag stripping below
    }
  }

  return decodeXmlEntities(
    xmlString
      .replace(/<\/a:p>/gi, '\n')
      .replace(/<a:br\s*\/>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s+/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

function extractReadableLegacyBinaryText(bytes: Uint8Array): string {
  const asciiMatches = new TextDecoder('latin1', { fatal: false })
    .decode(bytes)
    .match(/[A-Za-z0-9][A-Za-z0-9 ,.;:!?'"()\-/%]{14,}/g);

  const utf16Runs: string[] = [];
  let currentRun = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const code = bytes[i] | (bytes[i + 1] << 8);
    const isPrintable =
      (code >= 0x20 && code <= 0x7e) || code === 0x0a || code === 0x0d || code === 0x09;
    if (isPrintable) {
      currentRun += String.fromCharCode(code);
    } else {
      if (currentRun.trim().length >= 14) {
        utf16Runs.push(currentRun.trim());
      }
      currentRun = '';
    }
  }
  if (currentRun.trim().length >= 14) {
    utf16Runs.push(currentRun.trim());
  }

  const combined = [...(utf16Runs.length > 0 ? utf16Runs : []), ...(asciiMatches || [])]
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 14 && /[a-zA-Z]{3,}/.test(s));

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const line of combined) {
    const key = line.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(line);
    }
  }

  return unique.join('\n').trim();
}

function clampExtractedText(text: string): string {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (normalized.length <= MAX_EXTRACTED_TEXT_CHARS) {
    return normalized;
  }
  return `${normalized.slice(0, MAX_EXTRACTED_TEXT_CHARS)}\n\n[Truncated for size]`;
}

export async function extractDocumentText(
  file: File,
  kind: 'docx' | 'pptx' | 'text'
): Promise<string> {
  if (kind === 'text') {
    const raw = await file.text();
    const cleaned = clampExtractedText(raw);
    if (!cleaned) {
      throw new Error(`${file.name} appears to be empty.`);
    }
    return cleaned;
  }

  const arrayBuffer = await file.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);

  if (kind === 'docx') {
    if (isZipHeader(bytes)) {
      const mammothMod = await import('mammoth');
      const extractRawText =
        mammothMod.extractRawText || mammothMod.default?.extractRawText;
      if (!extractRawText) {
        throw new Error('Word extractor failed to load.');
      }
      const result = await extractRawText({ arrayBuffer });
      const cleaned = clampExtractedText(result.value || '');
      if (!cleaned) {
        throw new Error(`No readable text was found in ${file.name}.`);
      }
      return cleaned;
    }

    // Check plain/HTML/RTF disguised as .doc or legacy binary .doc
    const headerAscii = new TextDecoder('latin1').decode(bytes.slice(0, 64)).trimStart();
    if (headerAscii.startsWith('<html') || headerAscii.startsWith('<!DOCTYPE') || headerAscii.startsWith('<HTML')) {
      const htmlText = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
      const parsedDoc =
        typeof DOMParser !== 'undefined'
          ? new DOMParser().parseFromString(htmlText, 'text/html')
          : null;
      const cleaned = clampExtractedText(parsedDoc?.body?.textContent || htmlText.replace(/<[^>]+>/g, ' '));
      if (cleaned) return cleaned;
    }

    const legacyText = clampExtractedText(extractReadableLegacyBinaryText(bytes));
    if (legacyText.length >= 24) {
      return legacyText;
    }

    throw new Error(
      `Could not extract readable text from legacy .doc file "${file.name}". Please save it as .docx or .pdf and re-upload.`
    );
  }

  // PowerPoint (.pptx / .ppt)
  if (isZipHeader(bytes)) {
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(arrayBuffer);

    const slideEntries = Object.keys(zip.files)
      .map((path) => {
        const match = /^ppt\/slides\/slide(\d+)\.xml$/i.exec(path);
        return match ? { path, num: Number(match[1]) } : null;
      })
      .filter((item): item is { path: string; num: number } => item !== null)
      .sort((a, b) => a.num - b.num);

    if (slideEntries.length === 0) {
      throw new Error(`No slides were found inside ${file.name}.`);
    }

    const slideSections: string[] = [];
    for (const slide of slideEntries) {
      const xml = await zip.files[slide.path].async('string');
      const slideText = extractXmlSlideText(xml);
      if (slideText) {
        slideSections.push(`Slide ${slide.num}:\n${slideText}`);
      }
    }

    const cleaned = clampExtractedText(slideSections.join('\n\n'));
    if (!cleaned) {
      throw new Error(
        `No selectable text was found in ${file.name}. If slides are image-only, export as PDF or attach screenshots.`
      );
    }
    return cleaned;
  }

  const legacyPptText = clampExtractedText(extractReadableLegacyBinaryText(bytes));
  if (legacyPptText.length >= 24) {
    return legacyPptText;
  }

  throw new Error(
    `Could not extract readable text from legacy .ppt file "${file.name}". Please save it as .pptx or .pdf and re-upload.`
  );
}
