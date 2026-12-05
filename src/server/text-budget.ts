/**
 * Pure OCR sanitization and context-window token budgeting utilities.
 * Prevents oversized OCR blobs (inline base64 images, VLM repetition loops,
 * or raw multi-page dumps) from exceeding upstream LLM context limits.
 */

import { getKnownModelContextWindow } from '@/config/providers';

export const MAX_OCR_MARKDOWN_CHARS = 15_000;
export const MAX_SEARCH_SNIPPET_CHARS = 900;
export const MAX_SEARCH_CONTEXT_CHARS = 6_000;

/**
 * Returns the token context limit for the given model identifier across supported providers.
 */
export function getModelContextWindow(model?: string): number {
  const resolved = (model || process.env.SARVAM_MODEL || 'sarvam-105b-conversations').trim();
  return getKnownModelContextWindow(resolved);
}

/**
 * Conservatively estimates token count using script-aware character weights
 * so non-Latin Indic text and dense ASCII strings (e.g. numbers/URLs) never
 * undercount against tight context limits.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let ascii = 0;
  let nonAscii = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) <= 0x7f) {
      ascii++;
    } else {
      nonAscii++;
    }
  }
  return Math.ceil(ascii / 2.6 + nonAscii * 1.05);
}

/**
 * Truncates text to stay within maxChars while preserving both the beginning
 * (headers, IDs, dates) and ending (totals, signatures, conclusions).
 */
export function truncatePreserveEnds(
  text: string,
  maxChars: number,
  marker = '\n\n[... middle excerpt omitted for length ...]\n\n',
): string {
  if (maxChars <= 0) return '';
  if (text.length <= maxChars) return text;
  if (maxChars <= marker.length + 40) {
    return text.slice(0, maxChars).trimEnd();
  }

  const available = maxChars - marker.length;
  const headChars = Math.floor(available * 0.65);
  const tailChars = available - headChars;

  const head = text.slice(0, headChars).replace(/\s+\S*$/, '').trimEnd();
  const tail = text.slice(text.length - tailChars).replace(/^\S*\s+/, '').trimStart();

  return `${head}${marker}${tail}`;
}

/**
 * Truncates text so its conservative token estimate stays at or below maxTokens.
 */
export function fitTextToTokenBudget(text: string, maxTokens: number): string {
  if (!text || maxTokens <= 0) return '';
  const estimated = estimateTokens(text);
  if (estimated <= maxTokens) return text;

  const ratio = (maxTokens * 0.92) / estimated;
  let maxChars = Math.max(120, Math.floor(text.length * ratio));
  let trimmed = truncatePreserveEnds(text, maxChars);

  while (estimateTokens(trimmed) > maxTokens && maxChars > 120) {
    maxChars = Math.floor(maxChars * 0.8);
    trimmed = truncatePreserveEnds(text, maxChars);
  }

  return trimmed;
}

const IMAGE_OMITTED_MARKER = '[image omitted]';
const IMAGE_DATA_OMITTED_MARKER = '[image data omitted]';
const TRUNCATION_OMISSION_MARKER = '[... middle excerpt omitted for length ...]';

function isImagePlaceholderLine(trimmedLine: string): boolean {
  return trimmedLine === IMAGE_OMITTED_MARKER || trimmedLine === IMAGE_DATA_OMITTED_MARKER;
}

const VLM_OPENER_RE =
  /^(?:(?:The|This)\s+(?:given\s+|provided\s+|uploaded\s+|above\s+)?(?:image|photo|photograph|picture|graphic|icon|logo|symbol|illustration|figure|diagram|chart|graph|screenshot)\s+(?:features|depicts|shows|displays|illustrates|presents|contains|consists|captures|is|appears|resembles|portrays|highlights|represents|demonstrates|conveys)\b|An?\s+(?:[\w-]+\s+){0,4}(?:image|photo|photograph|picture|graphic|icon|logo|symbol|illustration|figure|diagram|chart|graph|screenshot)\s+(?:of|with|against|featuring|depicting|showing|displaying|on)\b|(?:Visual\s+description|Image\s+description|Caption)\s*:)/i;

const VLM_ESSAY_HEADING_RE =
  /^#{1,6}\s*(?:Analysis(?:\s+and\s+Description)?|Detailed\s+Description|Description|Visual\s+(?:Analysis|Elements)|Contextual\s+Knowledge|Relevant\s+Knowledge|Design\s+Elements|Color\s+Scheme|Typography|Symbolism|Potential\s+Uses|Functionality|Usage\s+Context|Psychological\s+Impact|Conclusion|Key\s+(?:Elements|Takeaways))\s*:?\s*$/gim;

const FACTUAL_VALUE_RE =
  /(?:[₹$€£]\s?\d|\b(?:Rs\.?|INR|USD)\s?\d|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b|\b\d{6,}\b)/i;

const DELIM_SCANNER = {
  '*': {
    escaped: /\\\*/g,
    doubles: /\*{2,}/g,
    listPrefix: /^\s*\*\s+/,
    open: /(?:^|[\s(>["'])\*(?=\S)/g,
    close: /(?<=\S)\*(?=$|[\s.,;:!?)\]"'])/g,
  },
  '_': {
    escaped: /\\_/g,
    doubles: /_{2,}/g,
    listPrefix: /^\s*_\s+/,
    open: /(?:^|[\s(>["'])_(?=\S)/g,
    close: /(?<=\S)_(?=$|[\s.,;:!?)\]"'])/g,
  },
} as const;

function stripWrappingDelimiter(text: string, delimiter: '*' | '_'): string {
  const trimmed = text.trim();
  const start = trimmed.startsWith(delimiter) ? 1 : 0;
  const end =
    trimmed.length > start && trimmed.endsWith(delimiter) && !trimmed.endsWith(delimiter.repeat(2))
      ? trimmed.length - 1
      : trimmed.length;
  return trimmed.slice(start, end).trim();
}

function isVlmCaptionText(rawBlock: string, delimiter: '*' | '_', wasTruncated = false): boolean {
  const inner = stripWrappingDelimiter(rawBlock, delimiter);
  if (!inner) return false;
  if (VLM_OPENER_RE.test(inner)) return true;

  const headingMatches = inner.match(VLM_ESSAY_HEADING_RE) || [];
  if (headingMatches.length >= 2) return true;
  if (
    headingMatches.length === 1 &&
    /\b(?:the|this)\s+(?:image|icon|logo|symbol|graphic|design)\b/i.test(inner)
  ) {
    return true;
  }

  return (
    wasTruncated &&
    /\b(?:###\s*Conclusion|minimalist(?:ic)?|contrast|color\s+scheme|user\s+interface)\b/i.test(inner)
  );
}

function updateDelimiterBalance(line: string, delimiter: '*' | '_', currentDepth: number): number {
  const matcher = DELIM_SCANNER[delimiter];
  // Ignore bold double delimiters and markdown list prefixes so only true italic delimiters affect depth
  const sanitized = line
    .replace(matcher.escaped, ' ')
    .replace(matcher.doubles, ' ')
    .replace(matcher.listPrefix, '  ');

  const opens = (sanitized.match(matcher.open) || []).length;
  const closes = (sanitized.match(matcher.close) || []).length;
  return currentDepth + opens - closes;
}

function findDelimitedBlockEnd(
  lines: string[],
  startIdx: number,
  delimiter: '*' | '_',
): { endIdx: number; closed: boolean; hitTruncationMarker: boolean } {
  const maxScan = Math.min(lines.length - 1, startIdx + 400);
  let depth = 0;

  for (let j = startIdx; j <= maxScan; j++) {
    const trimmed = lines[j].trim();
    if (j > startIdx && isImagePlaceholderLine(trimmed)) {
      return { endIdx: j - 1, closed: false, hitTruncationMarker: false };
    }
    if (j > startIdx && trimmed === TRUNCATION_OMISSION_MARKER) {
      return { endIdx: j - 1, closed: false, hitTruncationMarker: true };
    }

    depth = updateDelimiterBalance(lines[j], delimiter, depth);
    if (depth <= 0 && j >= startIdx) {
      return { endIdx: j, closed: true, hitTruncationMarker: false };
    }
  }

  return { endIdx: maxScan, closed: false, hitTruncationMarker: false };
}

function extractConciseCaptionSummary(rawBlock: string, delimiter: '*' | '_'): string {
  const inner = stripWrappingDelimiter(rawBlock, delimiter);
  const firstParagraph = inner.split(/\n\s*\n/)[0]?.replace(/\s+/g, ' ').trim() || '';
  if (!firstParagraph || /^#{1,6}\s/.test(firstParagraph)) return '';
  if (firstParagraph.length <= 320) return firstParagraph;
  return `${firstParagraph.slice(0, 317).replace(/\s+\S*$/, '').trimEnd()}...`;
}

/**
 * Strips bloated VLM image-description essays (e.g., Sarvam Doc AI descriptions of
 * UI icons, avatars, or decorative logos) that immediately follow embedded image
 * placeholders. Retains a concise 1-paragraph note if the caption's opening sentence
 * carries factual values (amounts, dates, emails, IDs) or if an attachment has no
 * non-caption OCR text at all (such as a pure photograph).
 */
function stripVlmImageCaptions(text: string): string {
  const lines = text.split(/\r?\n/);
  const keptLines: string[] = [];
  const fallbackSummaries: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trim();

    if (isImagePlaceholderLine(trimmed)) {
      let nextNonBlank = i + 1;
      while (nextNonBlank < lines.length && lines[nextNonBlank].trim() === '') {
        nextNonBlank++;
      }

      const candidateLine = nextNonBlank < lines.length ? lines[nextNonBlank].trim() : '';
      const delimMatch = candidateLine.match(/^([*_])(?!\1|\s)/);

      if (delimMatch) {
        const delimiter = delimMatch[1] as '*' | '_';
        const { endIdx, closed, hitTruncationMarker } = findDelimitedBlockEnd(
          lines,
          nextNonBlank,
          delimiter,
        );
        const blockText = lines.slice(nextNonBlank, endIdx + 1).join('\n');

        if ((closed || hitTruncationMarker) && isVlmCaptionText(blockText, delimiter, hitTruncationMarker)) {
          const summary = extractConciseCaptionSummary(blockText, delimiter);
          if (summary) {
            if (FACTUAL_VALUE_RE.test(summary)) {
              keptLines.push(`[Image note: ${summary}]`);
            } else {
              fallbackSummaries.push(summary);
            }
          }

          let resumeAt = endIdx + 1;

          // If an already-truncated document split a VLM caption across the omission marker, skip the orphaned tail too
          if (hitTruncationMarker && resumeAt < lines.length && lines[resumeAt].trim() === TRUNCATION_OMISSION_MARKER) {
            let tailStart = resumeAt + 1;
            while (tailStart < lines.length && lines[tailStart].trim() === '') {
              tailStart++;
            }
            const tailCloseOffset = lines
              .slice(tailStart, Math.min(lines.length, tailStart + 120))
              .findIndex((l) => {
                const lt = l.trim();
                return lt.length > 1 && lt.endsWith(delimiter) && !lt.endsWith(delimiter.repeat(2));
              });
            if (tailCloseOffset !== -1) {
              const tailEnd = tailStart + tailCloseOffset;
              const tailBlock = lines.slice(tailStart, tailEnd + 1).join('\n');
              if (isVlmCaptionText(tailBlock, delimiter, true)) {
                resumeAt = tailEnd + 1;
              }
            }
          }

          i = resumeAt;
          continue;
        }
      }

      keptLines.push(lines[i]);
      i++;
      continue;
    }

    keptLines.push(lines[i]);
    i++;
  }

  const remainingText = keptLines.join('\n');
  const realTextChars = keptLines
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !isImagePlaceholderLine(l) && l !== TRUNCATION_OMISSION_MARKER)
    .join('')
    .replace(/\s+/g, '').length;

  if (realTextChars < 30 && fallbackSummaries.length > 0) {
    const concise = fallbackSummaries.slice(0, 3).map((s) => `[Image summary: ${s}]`).join('\n\n');
    const leftover = remainingText.replace(/\[image(?: data)? omitted\]/gi, '').trim();
    return leftover ? `${leftover}\n\n${concise}` : concise;
  }

  return remainingText;
}

/**
 * Cleans OCR markdown by removing embedded base64/image payloads and bloated
 * VLM icon/logo caption essays, collapsing degenerate repetitive lines from VLM
 * output, normalizing whitespace, and bounding total length.
 */
export function sanitizeOcrMarkdown(
  raw: string,
  maxChars: number = MAX_OCR_MARKDOWN_CHARS,
): string {
  if (!raw) return '';

  let cleaned = raw
    // Strip markdown images with inline base64 data URIs
    .replace(/!\[[^\]\n]*\]\(\s*data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+\)/gi, IMAGE_OMITTED_MARKER)
    // Strip any remaining inline/relative markdown image tags (files inside upstream archives are not retained)
    .replace(/!\[[^\]\n]*\]\([^)\n]+\)/g, IMAGE_OMITTED_MARKER)
    // Strip HTML <img> tags (base64 or relative asset refs)
    .replace(/<img\b[^>]*>/gi, IMAGE_OMITTED_MARKER)
    // Strip any standalone data:image/...;base64,... payloads
    .replace(/data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]{64,}/gi, IMAGE_DATA_OMITTED_MARKER);

  cleaned = stripVlmImageCaptions(cleaned);

  // Collapse runs of identical lines (> 2 consecutive duplicates) to mitigate OCR repetition loops
  const lines = cleaned.split(/\r?\n/);
  const deduped: string[] = [];
  let prevLine = '';
  let repeatCount = 0;

  for (const line of lines) {
    const normalized = line.trimEnd();
    if (normalized === prevLine && normalized.length > 0) {
      repeatCount++;
      if (repeatCount <= 2) {
        deduped.push(normalized);
      } else if (repeatCount === 3) {
        deduped.push('[... repeated lines omitted ...]');
      }
    } else {
      prevLine = normalized;
      repeatCount = 1;
      deduped.push(normalized);
    }
  }

  cleaned = deduped
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return truncatePreserveEnds(cleaned, maxChars);
}
