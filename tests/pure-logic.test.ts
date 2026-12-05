/**
 * Unit tests for pure domain, grounding, extraction, and validation logic.
 * Run with: node --loader ./scripts/loader.mjs --experimental-strip-types tests/pure-logic.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import enMessages from '../src/messages/en.ts';

import {
  normalizeOcrText,
  extractContactsFromText,
  verifyEvidenceSnippet,
  cleanExtractedEmail,
  isDummyEmail,
} from '../src/server/extract.ts';

import {
  detectScriptLanguage,
  checkScriptMismatch,
} from '../src/server/sarvam/translate.ts';

import {
  normalizeRecipientQuery,
  scoreContactRelevance,
  isOfficialDomain,
} from '../src/server/search/index.ts';

import {
  verifyBlockGrounding,
  ensureDisclaimerBlock,
  DISCLAIMER_TEXT,
} from '../src/server/grounding.ts';

import { isPrivateIp } from '../src/server/search/ssrf.ts';

import {
  getDocType,
  isValidDocType,
  docTypes,
} from '../src/config/doctypes.ts';

import {
  getTone,
  isValidTone,
  isToneAllowedForType,
} from '../src/config/tones.ts';

import {
  languages,
  isValidLang,
  isSttSupported,
  isTtsSupported,
  isTranslateSupported,
} from '../src/config/languages.ts';

import {
  BlockRoleSchema,
  FactSchema,
  SegmentSchema,
  CaseStateSchema,
  DraftSchema,
  CommandResultSchema,
  ApiErrorSchema,
  VisionStatusResponseSchema,
} from '../src/contracts/index.ts';

import { formatTime } from '../src/lib/audio.ts';
import { parseSarvamSttResult } from '../src/server/sarvam/stt.ts';
import { LIMITS } from '../src/server/rate-limit.ts';
import {
  UnderstandLlmOutputSchema,
  buildUnderstandSystemPrompt,
  buildUnderstandUserPrompt,
} from '../src/server/prompts/understand.ts';
import { buildDraftPrompt } from '../src/server/prompts/draft.ts';
import {
  estimateTokens,
  sanitizeOcrMarkdown,
  MAX_OCR_MARKDOWN_CHARS,
} from '../src/server/text-budget.ts';
import {
  extractMarkdownFromVisionPayload,
  validateFileMagic,
  inspectPdfBeforeUpload,
  MAX_ZIP_ENTRIES,
} from '../src/server/sarvam/vision.ts';
import {
  getUserProfileWarnings,
  validateDocumentTitle,
  validateSendEmail,
  validateUserProfile,
  validateUserProfileField,
} from '../src/lib/validation.ts';
import {
  inspectDocumentMagic,
  inspectPdfStructure,
} from '../src/lib/pdf-inspect.ts';
import { buildBudgetedDocumentContext } from '../src/server/context/builder.ts';
import zlib from 'node:zlib';

// ── 1. Email Regex & OCR Normalization ───────────────────────────────────────

test('normalizeOcrText removes spaces around @ and dots', () => {
  const ocrArtifact = 'customer . support @ company . com';
  const normalized = normalizeOcrText(ocrArtifact);
  assert.equal(normalized, 'customer.support@company.com');

  const spaceInCom = 'help@service.c om';
  assert.equal(normalizeOcrText(spaceInCom), 'help@service.com');
});

test('extractContactsFromText extracts emails and sets confidence', () => {
  const sampleDoc = `
    Electricity Board Bill
    Consumer No: 10928374
    For complaints email: support@bescom.gov.in or call 1912.
    Official portal: https://bescom.karnataka.gov.in/portal/grievance
  `;
  const result = extractContactsFromText(sampleDoc, 'doc_test');
  assert.equal(result.contacts.length, 1);
  assert.equal(result.contacts[0].email, 'support@bescom.gov.in');
  assert.equal(result.contacts[0].origin, 'document');
  assert.equal(result.contacts[0].trust, 'from_user_doc');
  assert.equal(result.contacts[0].needsConfirmation, false);
  assert.equal(result.portalUrls.length, 1);
  assert.match(result.portalUrls[0], /bescom/);
});

test('verifyEvidenceSnippet validates verbatim matches', () => {
  const source = 'My electricity bill for May was ₹1,450 instead of ₹800.';
  assert.equal(verifyEvidenceSnippet('₹1,450', source), true);
  assert.equal(verifyEvidenceSnippet('may was ₹1,450', source), true);
  // Extra spaces are normalized
  assert.equal(verifyEvidenceSnippet('May   was  ₹1,450', source), true);
  // Non-matching snippet returns false
  assert.equal(verifyEvidenceSnippet('₹2,000', source), false);
});

// ── 2. Grounding Policies (strict, facts, creative) ──────────────────────────

test('Grounding: strict policy flags unverified when evidence or facts missing', () => {
  const sourceText = 'Account 123456 has a disputed charge of ₹500.';
  const facts = ['123456', '₹500'];

  const verifiedBlock = {
    id: 'b1',
    role: 'body' as const,
    text: 'Please dispute charge of ₹500 on account 123456.',
    evidenceIds: ['ev_1'],
    grounding: 'verified' as const,
  };
  assert.equal(
    verifyBlockGrounding(verifiedBlock, 'strict', sourceText, facts),
    'verified',
  );

  // Missing evidence ID in strict policy
  const noEvidenceBlock = {
    ...verifiedBlock,
    evidenceIds: [],
  };
  assert.equal(
    verifyBlockGrounding(noEvidenceBlock, 'strict', sourceText, facts),
    'unverified',
  );

  // Invented number in strict policy
  const inventedNumberBlock = {
    ...verifiedBlock,
    text: 'Please dispute charge of ₹9,999 on account 123456.',
  };
  assert.equal(
    verifyBlockGrounding(inventedNumberBlock, 'strict', sourceText, facts),
    'unverified',
  );
});

test('Grounding: facts policy allows free wording but flags foreign numbers', () => {
  const sourceText = 'The meeting was held on 15 March with 4 participants.';
  const facts = ['15 March', '4'];

  const freeWordingBlock = {
    id: 'b2',
    role: 'body' as const,
    text: 'Four members gathered for a productive session on 15 March.',
    evidenceIds: [],
    grounding: 'verified' as const,
  };
  assert.equal(
    verifyBlockGrounding(freeWordingBlock, 'facts', sourceText, facts),
    'verified',
  );

  // Unaccounted foreign number
  const foreignNumBlock = {
    id: 'b3',
    role: 'body' as const,
    text: 'Four members met on 15 March and agreed on budget 987654.',
    evidenceIds: [],
    grounding: 'verified' as const,
  };
  assert.equal(
    verifyBlockGrounding(foreignNumBlock, 'facts', sourceText, facts),
    'unverified',
  );
});

test('Grounding: creative policy allows invented text but flags real emails/phones', () => {
  const creativeBlock = {
    id: 'b4',
    role: 'stanza' as const,
    text: 'A wandering spirit in the silent moonlight, singing dreams of tomorrow.',
    evidenceIds: [],
    grounding: 'verified' as const,
  };
  assert.equal(
    verifyBlockGrounding(creativeBlock, 'creative', '', []),
    'verified',
  );

  // Invented email in creative writing is flagged unverified
  const inventedContactBlock = {
    id: 'b5',
    role: 'stanza' as const,
    text: 'Write to the phantom at ghost@netherworld.com or call 9876543210.',
    evidenceIds: [],
    grounding: 'verified' as const,
  };
  assert.equal(
    verifyBlockGrounding(inventedContactBlock, 'creative', '', []),
    'unverified',
  );
});

// ── 3. Locked Disclaimer ────────────────────────────────────────────────────

test('ensureDisclaimerBlock appends locked disclaimer for legal types', () => {
  const initialBlocks = [
    {
      id: 'b1',
      role: 'body' as const,
      text: 'Formal RTI text.',
      evidenceIds: [],
      grounding: 'verified' as const,
    },
  ];

  const withDisclaimer = ensureDisclaimerBlock(initialBlocks, true);
  assert.equal(withDisclaimer.length, 2);
  const disc = withDisclaimer.find((b) => b.role === 'disclaimer');
  assert.ok(disc);
  assert.equal(disc.locked, true);
  assert.equal(disc.text, DISCLAIMER_TEXT);

  // Running it again preserves existing locked disclaimer
  const again = ensureDisclaimerBlock(withDisclaimer, true);
  assert.equal(again.length, 2);
});

test('ensureDisclaimerBlock strips disclaimer when disclaimer is false', () => {
  const blocksWithDisc = [
    {
      id: 'b1',
      role: 'body' as const,
      text: 'Poem stanza.',
      evidenceIds: [],
      grounding: 'verified' as const,
    },
    {
      id: 'b_disc',
      role: 'disclaimer' as const,
      text: DISCLAIMER_TEXT,
      evidenceIds: [],
      grounding: 'verified' as const,
      locked: true,
    },
  ];
  const cleaned = ensureDisclaimerBlock(blocksWithDisc, false);
  assert.equal(cleaned.length, 1);
  assert.equal(cleaned[0].role, 'body');
});

// ── 4. SSRF IP Range Checks ─────────────────────────────────────────────────

test('isPrivateIp detects loopback, link-local, and RFC 1918 ranges', () => {
  // Loopback
  assert.equal(isPrivateIp('127.0.0.1'), true);
  assert.equal(isPrivateIp('127.255.0.1'), true);

  // RFC 1918
  assert.equal(isPrivateIp('10.0.0.1'), true);
  assert.equal(isPrivateIp('10.254.1.1'), true);
  assert.equal(isPrivateIp('192.168.1.1'), true);
  assert.equal(isPrivateIp('172.16.0.1'), true);
  assert.equal(isPrivateIp('172.31.255.255'), true);

  // Link-local / Cloud metadata (AWS/GCP/Azure)
  assert.equal(isPrivateIp('169.254.169.254'), true);
  assert.equal(isPrivateIp('0.0.0.0'), true);

  // Public IPs must NOT be flagged as private
  assert.equal(isPrivateIp('8.8.8.8'), false);
  assert.equal(isPrivateIp('1.1.1.1'), false);
  assert.equal(isPrivateIp('142.250.190.46'), false);

  // IPv6
  assert.equal(isPrivateIp('::1'), true);
  assert.equal(isPrivateIp('fe80::1'), true);
  assert.equal(isPrivateIp('fc00::1'), true);
});

// ── 5. Config Registries and Validation ──────────────────────────────────────

test('doctypes registry is valid and includes all required categories', () => {
  assert.ok(docTypes.length >= 15);
  assert.equal(isValidDocType('grievance'), true);
  assert.equal(isValidDocType('rti'), true);
  assert.equal(isValidDocType('internship_email'), true);
  assert.equal(isValidDocType('abstract'), true);
  assert.equal(isValidDocType('poem'), true);
  assert.equal(isValidDocType('custom'), true);
  assert.equal(isValidDocType('auto'), true);
  assert.equal(isValidDocType('non_existent_type'), false);

  const rti = getDocType('rti');
  assert.ok(rti);
  assert.equal(rti.category, 'official');
  assert.equal(rti.grounding, 'strict');
  assert.equal(rti.disclaimer, true);
  assert.equal(rti.hasRecipient, true);

  for (const dt of docTypes) {
    assert.ok(enMessages[dt.labelKey], `Missing en labelKey for ${dt.id}: ${dt.labelKey}`);
    assert.ok(enMessages[dt.descriptionKey], `Missing en descriptionKey for ${dt.id}: ${dt.descriptionKey}`);
  }
});

test('tone registry validates allowed tones per type', () => {
  assert.equal(isValidTone('formal'), true);
  assert.equal(isValidTone('urgent'), true);
  assert.equal(isValidTone('poetic'), true);
  assert.equal(isValidTone('made_up_tone'), false);

  // Grievance allows formal and firm
  const grievance = getDocType('grievance')!;
  assert.equal(
    isToneAllowedForType('formal', grievance.allowedTones, grievance.category),
    true,
  );
  assert.equal(
    isToneAllowedForType('firm', grievance.allowedTones, grievance.category),
    true,
  );
  // Grievance does not allow poetic tone
  assert.equal(
    isToneAllowedForType('poetic', grievance.allowedTones, grievance.category),
    false,
  );
});

test('languages registry supports Indian languages and queries', () => {
  assert.equal(isValidLang('en-IN'), true);
  assert.equal(isValidLang('hi-IN'), true);
  assert.equal(isValidLang('gu-IN'), true);
  assert.equal(isValidLang('mr-IN'), true);
  assert.equal(isValidLang('xx-YY'), false);

  assert.equal(isSttSupported('hi-IN'), true);
  assert.equal(isTtsSupported('hi-IN'), true);
  assert.equal(isTranslateSupported('gu-IN'), true);

  const validSarvamModes = new Set(['transcribe', 'translate', 'indic-en', 'verbatim', 'translit', 'codemix']);
  for (const lang of languages) {
    if (lang.stt && lang.sttMode) {
      assert.ok(validSarvamModes.has(lang.sttMode), `Language ${lang.code} has invalid sttMode: ${lang.sttMode}`);
    }
    if (lang.tts && lang.ttsVoice) {
      assert.ok(typeof lang.ttsVoice === 'string' && lang.ttsVoice.length > 0);
    }
  }
});

// ── 6. Contracts Schema Validation ──────────────────────────────────────────

test('Zod contracts validate core domain structures', () => {
  // Segment validation
  const validSegment = SegmentSchema.safeParse({
    id: 'seg_1',
    startMs: 0,
    endMs: 1500,
    text: 'Namaste',
    lang: 'hi-IN',
  });
  assert.equal(validSegment.success, true);

  // Segment validation with null/undefined timestamps (resilience test)
  const nullSegment = SegmentSchema.safeParse({
    id: 'seg_2',
    startMs: null,
    endMs: null,
    text: 'Namaste',
    lang: 'hi-IN',
  });
  assert.equal(nullSegment.success, true);
  if (nullSegment.success) {
    assert.equal(nullSegment.data.startMs, 0);
    assert.equal(nullSegment.data.endMs, 0);
  }

  // Block role validation
  const validRole = BlockRoleSchema.safeParse('salutation');
  assert.equal(validRole.success, true);
  const invalidRole = BlockRoleSchema.safeParse('footer_widget');
  assert.equal(invalidRole.success, false);

  // Command result validation (discriminated union)
  const validCmd = CommandResultSchema.safeParse({
    intent: 'SET_TONE',
    tone: { id: 'formal' },
  });
  assert.equal(validCmd.success, true);

  // ApiError schema validation
  const validErr = ApiErrorSchema.safeParse({
    code: 'ACCESS_DENIED',
    message: 'Invalid access code',
    retryable: false,
    requestId: 'req_123',
  });
  assert.equal(validErr.success, true);

  const failedVision = VisionStatusResponseSchema.safeParse({
    state: 'failed',
    error: 'Unsupported image format',
  });
  assert.equal(failedVision.success, true);
});

// ── 7. Script Detection and Language Safeguards ──────────────────────────────

test('detectScriptLanguage accurately recognizes Indic and Latin scripts', () => {
  assert.equal(detectScriptLanguage('ગ્રેડિંગ અંગેની ફરિયાદ'), 'gu-IN');
  assert.equal(detectScriptLanguage('यह एक औपचारिक पत्र है'), 'hi-IN');
  assert.equal(detectScriptLanguage('ଓଡ଼ିଆ ଭାଷା'), 'or-IN');
  assert.equal(detectScriptLanguage('This is a formal letter'), 'en-IN');
  assert.equal(detectScriptLanguage('12345 67890'), null);
});

test('checkScriptMismatch flags language mismatch between expected and actual text', () => {
  // Gujarati text when English (en-IN) is expected -> Mismatch flagged!
  const gujaratiInEnglish = checkScriptMismatch(
    'હું આ પત્ર દ્વારા આપનું ધ્યાન મારા સેમેસ્ટર 4 ના પરિણામ તરફ દોરવા માંગુ છું.',
    'en-IN',
  );
  assert.equal(gujaratiInEnglish.hasMismatch, true);
  assert.equal(gujaratiInEnglish.detectedLang, 'gu-IN');

  // English text when English is expected -> No mismatch
  const englishInEnglish = checkScriptMismatch(
    'I am writing to bring your attention to my semester results.',
    'en-IN',
  );
  assert.equal(englishInEnglish.hasMismatch, false);

  // Gujarati text when Gujarati is expected -> No mismatch
  const gujaratiInGujarati = checkScriptMismatch(
    'ગ્રેડિંગ અંગેની ફરિયાદ',
    'gu-IN',
  );
  assert.equal(gujaratiInGujarati.hasMismatch, false);
});

// ── 8. Voice Timer & STT Uncapped Duration ───────────────────────────────────

test('Recording timer: formatTime correctly converts seconds to MM:SS', () => {
  assert.equal(formatTime(0), '0:00');
  assert.equal(formatTime(5), '0:05');
  assert.equal(formatTime(9), '0:09');
  assert.equal(formatTime(10), '0:10');
  assert.equal(formatTime(59), '0:59');
  assert.equal(formatTime(60), '1:00');
  assert.equal(formatTime(65), '1:05');
  assert.equal(formatTime(125), '2:05');
  assert.equal(formatTime(600), '10:00');
  assert.equal(formatTime(3665), '61:05');
});

test('STT limits: speech-to-text daily limits are removed and uncapped', () => {
  assert.equal(LIMITS.sttMinutesPerDay, Infinity);
});

test('STT parsing: parseSarvamSttResult normalizes words and sentence boundaries', () => {
  const result = parseSarvamSttResult(
    {
      transcript: 'First sentence. Second sentence with several words here!',
      language_code: 'hi-IN',
      timestamps: {
        words: [
          'First',
          'sentence.',
          'Second',
          'sentence',
          'with',
          'several',
          'words',
          'here!',
        ],
        start_time_seconds: [0.0, 0.5, 1.2, 1.6, 2.0, 2.3, 2.6, 3.0],
        end_time_seconds: [0.4, 1.0, 1.5, 1.9, 2.2, 2.5, 2.9, 3.4],
      },
    },
    'hi-IN',
  );

  assert.equal(result.detectedLang, 'hi-IN');
  assert.equal(result.segments.length, 2);
  assert.equal(result.segments[0].text, 'First sentence.');
  assert.equal(result.segments[0].startMs, 0);
  assert.equal(result.segments[0].endMs, 1000);
  assert.equal(result.segments[1].text, 'Second sentence with several words here!');
  assert.equal(result.segments[1].startMs, 1200);
  assert.equal(result.segments[1].endMs, 3400);
});

test('STT parsing: fallback to single segment if no timestamps', () => {
  const result = parseSarvamSttResult(
    {
      transcript: 'Direct transcript without word timestamps',
      language_code: 'en-IN',
    },
    'auto',
  );

  assert.equal(result.detectedLang, 'en-IN');
  assert.equal(result.segments.length, 1);
  assert.equal(result.segments[0].text, 'Direct transcript without word timestamps');
});

// ── 9. Understand LLM Schema Normalization ───────────────────────────────────

test('UnderstandLlmOutputSchema gracefully normalizes missing customDef fields', () => {
  // Simulates the exact LLM output shape that previously failed:
  // Missing customDef.label and missing question in requiredFacts
  const rawLlmOutput = {
    detectedDocTypeId: 'custom',
    docTypeConfidence: 0.9,
    customDef: {
      layout: 'letter',
      skeleton: ['sender', 'recipient', 'body'],
      requiredFacts: [
        { key: 'student_name', label: 'Student Name' },
        { key: 'roll_number', label: 'Roll Number' },
      ],
    },
    extractedFacts: [],
    missingFacts: [],
  };

  const parsed = UnderstandLlmOutputSchema.safeParse(rawLlmOutput);
  assert.equal(parsed.success, true);
  if (parsed.success) {
    assert.equal(parsed.data.customDef?.label, 'Custom Document');
    assert.equal(parsed.data.customDef?.requiredFacts.length, 2);
    assert.equal(parsed.data.customDef?.requiredFacts[0].question, 'Please provide Student Name');
    assert.equal(parsed.data.customDef?.requiredFacts[1].question, 'Please provide Roll Number');
  }
});

// ── 10. Universal Web Grounding & Recipient Resolution ────────────────────────

test('cleanExtractedEmail & isDummyEmail: sanitizes and filters placeholder emails', () => {
  assert.equal(cleanExtractedEmail('cmog@gujarat.gov.in.The'), 'cmog@gujarat.gov.in');
  assert.equal(cleanExtractedEmail('cmog@gujarat.gov.in.'), 'cmog@gujarat.gov.in');
  assert.equal(cleanExtractedEmail('support@sbi.co.in!'), 'support@sbi.co.in');

  assert.equal(isDummyEmail('name@example.com'), true);
  assert.equal(isDummyEmail('user@example.org'), true);
  assert.equal(isDummyEmail('test@placeholder.com'), true);
  assert.equal(isDummyEmail('cmog@gujarat.gov.in'), false);
  assert.equal(isDummyEmail('grievance@rbi.org.in'), false);
});

test('normalizeRecipientQuery: normalizes colloquial state titles to official designations', () => {
  const norm1 = normalizeRecipientQuery('pm of gujarat');
  assert.equal(norm1.wasNormalized, true);
  assert.equal(norm1.officialDesignation, 'Chief Minister of Gujarat');

  const norm2 = normalizeRecipientQuery('prime minister of maharashtra');
  assert.equal(norm2.wasNormalized, true);
  assert.equal(norm2.officialDesignation, 'Chief Minister of Maharashtra');

  const norm3 = normalizeRecipientQuery('pm of india');
  assert.equal(norm3.wasNormalized, false);

  const norm4 = normalizeRecipientQuery('write a letter to pm of gujarat regarding road issues');
  assert.equal(norm4.wasNormalized, true);
  assert.match(norm4.normalized, /Chief Minister of Gujarat CMO/);
});

test('scoreContactRelevance: prioritizes official government domains and matching entities', () => {
  const scoreGuj = scoreContactRelevance('cmog@gujarat.gov.in', 'Chief Minister of Gujarat');
  const scoreTn = scoreContactRelevance('cmo@tn.gov.in', 'Chief Minister of Gujarat');
  const scoreGeneric = scoreContactRelevance('info@randomsite.com', 'Chief Minister of Gujarat');

  assert.ok(scoreGuj > scoreTn, 'Matching state domain must score higher than non-matching state domain');
  assert.ok(scoreTn > scoreGeneric, 'Official .gov.in must score higher than commercial domain');
});

test('isOfficialDomain: recognizes government and educational TLDs', () => {
  assert.equal(isOfficialDomain('gujarat.gov.in'), true);
  assert.equal(isOfficialDomain('delhi.nic.in'), true);
  assert.equal(isOfficialDomain('iitb.ac.in'), true);
  assert.equal(isOfficialDomain('randomblog.com'), false);
  assert.equal(isOfficialDomain('hdfcbank.com', 'HDFC Bank'), true);
});

// ── 11. OCR Sanitization, Token Budgeting & Prompt Optimization ───────────────

function makeStoredZip(entries: Array<{ name: string; content: string }>): Uint8Array {
  const utf8 = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = utf8.encode(entry.name);
    const dataBytes = utf8.encode(entry.content);

    const local = new Uint8Array(30 + nameBytes.length + dataBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true); // stored
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(dataBytes, 30 + nameBytes.length);
    localParts.push(local);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);

    offset += local.length;
  }

  const cdSize = cdParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + cdSize + 22);
  let pos = 0;
  for (const p of [...localParts, ...cdParts, eocd]) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

test('sanitizeOcrMarkdown strips inline base64 payloads, collapses loops, and bounds size', () => {
  const hugeBase64 = 'A'.repeat(180_000);
  const raw = [
    'Invoice #INV-42',
    `![receipt](data:image/jpeg;base64,${hugeBase64})`,
    `<img src="data:image/png;base64,${hugeBase64}" alt="logo" />`,
    'Repeated noise line',
    'Repeated noise line',
    'Repeated noise line',
    'Repeated noise line',
    'Repeated noise line',
    'Total Paid: ₹1,250',
  ].join('\n');

  const cleaned = sanitizeOcrMarkdown(raw);
  assert.ok(cleaned.length <= MAX_OCR_MARKDOWN_CHARS);
  assert.equal(cleaned.includes('AAAA'), false);
  assert.match(cleaned, /Invoice #INV-42/);
  assert.match(cleaned, /Total Paid: ₹1,250/);
  assert.match(cleaned, /repeated lines omitted/);
});

test('sanitizeOcrMarkdown strips VLM icon/logo essays before truncation so middle fields remain intact', () => {
  const makeIconEssay = (desc: string) =>
    [
      '![icon](data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==)',
      '',
      `*The image features ${desc}. This icon has *clear* contrast.`,
      '',
      '### Analysis and Description:',
      '1. **Color Scheme**: High contrast minimalist layout for accessibility.',
      '2. **Visual Design**: Often used in modern interfaces.',
      '',
      '### Contextual Knowledge:',
      'Useful across mobile applications for clear user guidance. '.repeat(60),
      '',
      '### Conclusion:',
      'Overall a clean and easily recognizable UI element.*',
    ].join('\n');

  const raw = [
    makeIconEssay('a simple green circle with a white back arrow'),
    'Transaction Successful',
    '04:17 pm on 11 Oct 2026',
    makeIconEssay('a blue avatar circle with initials H and L'),
    'Paid to ACME SERVICES PVT LTD',
    '₹40.01',
    'care@acmeservices.in',
    makeIconEssay('a stylized list menu icon'),
    'Debited from: HDFC Bank XX9012',
    'UTR: 628511998877',
    makeIconEssay('an upward caret symbol'),
    'Transaction ID: TXN261011161749',
    makeIconEssay('two overlapping document pages'),
    'Share Receipt',
  ].join('\n\n');

  assert.ok(raw.length > MAX_OCR_MARKDOWN_CHARS, 'Fixture should exceed cap before VLM cleanup');

  const cleaned = sanitizeOcrMarkdown(raw);
  assert.ok(cleaned.length < 1000, `Expected compact clean output, got ${cleaned.length} chars`);
  assert.equal(cleaned.includes('[... middle excerpt omitted for length ...]'), false);
  assert.equal(cleaned.includes('Analysis and Description'), false);
  assert.equal(cleaned.includes('[image omitted]'), false);
  assert.match(cleaned, /Transaction Successful/);
  assert.match(cleaned, /Debited from: HDFC Bank XX9012/);
  assert.match(cleaned, /UTR: 628511998877/);
  assert.match(cleaned, /Transaction ID: TXN261011161749/);
});

test('sanitizeOcrMarkdown preserves legal italic notes, factual image notes, and pure-photo summaries', () => {
  const invoiceWithNotes = [
    '![logo](images/company_logo.png)',
    '',
    '*The image depicts a golden emblem on white paper.\n\n### Analysis:\nMinimalistic corporate crest.\n\n### Conclusion:\nClean logo.*',
    '',
    'Invoice #INV-889 | Balance Due: ₹4,500',
    '',
    '![stamp](images/stamp.png)',
    '',
    '*The image shows a rubber stamp reading "PAID ₹4,500 on 14/10/2026, Ref 98234120".\n\n### Conclusion:\nOfficial circular seal.*',
    '',
    '![sig](images/signature.png)',
    '',
    '*All disputes subject to Ahmedabad jurisdiction.*',
  ].join('\n');

  const cleanedInvoice = sanitizeOcrMarkdown(invoiceWithNotes);
  assert.equal(cleanedInvoice.includes('golden emblem'), false);
  assert.match(cleanedInvoice, /Invoice #INV-889/);
  assert.match(cleanedInvoice, /\[Image note: The image shows a rubber stamp reading "PAID ₹4,500 on 14\/10\/2026, Ref 98234120"\.\]/);
  assert.match(cleanedInvoice, /\*All disputes subject to Ahmedabad jurisdiction\.\*/);

  const purePhotoOnly = [
    '![photo](data:image/jpeg;base64,/9j/4AAQ)',
    '',
    '*The image shows a cracked wall with heavy water seepage near the main electrical panel.',
    '',
    '### Analysis:',
    'Moisture staining is visible across the upper plaster layer.',
    '',
    '### Conclusion:',
    'Indicates potential plumbing leakage.*',
  ].join('\n');

  const cleanedPhoto = sanitizeOcrMarkdown(purePhotoOnly);
  assert.match(cleanedPhoto, /^\[Image summary: The image shows a cracked wall/);
  assert.equal(cleanedPhoto.includes('### Analysis'), false);
});

test('sanitizeOcrMarkdown strips pre-truncated split VLM captions without eating following text', () => {
  const preTruncated = [
    '[image omitted]',
    '',
    '*The image depicts two overlapping rectangles representing a document.',
    '',
    '### Analysis and Description:',
    '- **Usage**: Used to open or edit files.',
    '',
    '[... middle excerpt omitted for length ...]',
    '',
    'and creativity in digital interfaces.',
    '',
    '### Conclusion:',
    'A clear minimalist file icon.*',
    '',
    'Split Expense',
    'Reference: ABC-778899',
  ].join('\n');

  const cleaned = sanitizeOcrMarkdown(preTruncated);
  assert.equal(cleaned.includes('overlapping rectangles'), false);
  assert.equal(cleaned.includes('### Conclusion'), false);
  assert.match(cleaned, /Split Expense/);
  assert.match(cleaned, /Reference: ABC-778899/);
});

test('extractMarkdownFromVisionPayload extracts multi-page ZIP markdown and rejects binary non-ZIPs', () => {
  const hugeBase64 = 'B'.repeat(160_000);
  const zip = makeStoredZip([
    { name: 'page_1.md', content: `Header details\n![img](data:image/jpeg;base64,${hugeBase64})` },
    { name: 'page_2.md', content: 'Footer amount ₹500' },
  ]);

  const md = extractMarkdownFromVisionPayload(zip, 'application/zip');
  assert.match(md, /Header details/);
  assert.match(md, /Footer amount ₹500/);
  assert.equal(md.includes('BBBB'), false);

  assert.throws(
    () => extractMarkdownFromVisionPayload(new Uint8Array([1, 2, 3, 4, 5]), 'image/jpeg'),
    /Unexpected binary document parser response/,
  );
});

test('buildUnderstandSystemPrompt scopes schema dynamically and avoids hardcoded examples', () => {
  const autoPrompt = buildUnderstandSystemPrompt({ docTypeId: 'auto' });
  const focusedPrompt = buildUnderstandSystemPrompt({ docTypeId: 'billing_dispute' });
  const customPrompt = buildUnderstandSystemPrompt({ docTypeId: 'custom' });

  assert.ok(focusedPrompt.length < autoPrompt.length, 'Focused prompt should be smaller than auto catalog');
  assert.equal(focusedPrompt.includes('short_story'), false, 'Focused prompt should exclude unrelated catalog types');
  assert.match(focusedPrompt, /invoiceNumber/);
  assert.equal(focusedPrompt.includes('"customDef"'), false);
  assert.match(customPrompt, /"customDef"/);
  assert.equal(autoPrompt.includes('CoolAir'), false);
  assert.equal(autoPrompt.includes('Scholarship Appeal'), false);
});

test('buildUnderstandUserPrompt deduplicates identical brief/segment and stays under token budget', () => {
  const promptText = 'વાળાએ મને એમ કીધું કે તમારું payment આવ્યું નથી પણ proof છે.';
  const oversizedDoc = 'Payment reference line 12345. '.repeat(10_000);

  const built = buildUnderstandUserPrompt({
    docTypeId: 'billing_dispute',
    customBrief: promptText,
    segments: [{ id: 'seg_1', text: promptText, lang: 'gu-IN' }],
    docs: [{ id: 'doc_1', name: 'unnamed (1).jpg', markdown: oversizedDoc }],
    inputLang: 'gu-IN',
    maxPromptTokens: 12_000,
  });

  // Single occurrence of the duplicated prompt text
  assert.equal(built.split(promptText).length - 1, 1);
  assert.ok(estimateTokens(built) <= 12_000, `Expected <= 12000 tokens, got ${estimateTokens(built)}`);
});

test('buildDraftPrompt keeps only active layout rule and deduplicates matching brief', () => {
  const { systemPrompt, userPrompt } = buildDraftPrompt({
    caseState: {
      caseId: 'c1',
      docType: 'billing_dispute',
      docTypeSource: 'user',
      params: {},
      inputLang: 'gu-IN',
      segments: [{ id: 's1', startMs: 0, endMs: 0, text: 'Same brief text', lang: 'gu-IN' }],
      customBrief: 'Same brief text',
      evidence: [],
      docs: [],
      facts: [],
      missing: [],
      contacts: [],
      round: 0,
    },
    letterLang: 'en-IN',
    tone: { id: 'formal' },
    params: {},
    today: '2026-11-28',
  });

  assert.equal(systemPrompt.includes("Layout 'verse'"), false);
  assert.equal(systemPrompt.includes('Chief Minister'), false);
  assert.equal(userPrompt.split('Same brief text').length - 1, 1);
  assert.match(systemPrompt, /Never copy or infer the recipient's city or address from the sender's residential address/);
});

test('buildUnderstandSystemPrompt treats template fields as hints and keeps question count model-driven', () => {
  const autoPrompt = buildUnderstandSystemPrompt({ docTypeId: 'auto' });
  const focusedPrompt = buildUnderstandSystemPrompt({ docTypeId: 'grievance' });

  assert.equal(autoPrompt.includes('req:['), false, 'Auto catalog should not force checklist fields');
  assert.equal(autoPrompt.includes('at most 2'), false, 'Should not hardcode a 2-question limit');
  assert.match(focusedPrompt, /Typical context fields/);
  assert.match(focusedPrompt, /Situation-Aware/);
});

test('buildDraftPrompt enforces document voice without echoing edit commands', () => {
  const { systemPrompt, userPrompt } = buildDraftPrompt({
    caseState: {
      caseId: 'c_edit',
      docType: 'formal_application',
      docTypeSource: 'auto',
      params: {},
      inputLang: 'en-IN',
      segments: [],
      customBrief: 'Original brief',
      evidence: [],
      docs: [],
      facts: [
        { key: 'name', label: 'Name', value: 'Harsh', evidenceIds: [], confidence: 1, status: 'extracted' },
      ],
      missing: [],
      contacts: [],
      round: 0,
    },
    letterLang: 'en-IN',
    tone: { id: 'formal' },
    params: {},
    today: '2026-11-28',
    instruction: 'Update MIS number to 112415076 and set date to 30 December 2026',
    currentDraft: {
      caseId: 'c_edit',
      version: 1,
      lang: 'en-IN',
      docType: 'formal_application',
      layout: 'letter',
      tone: { id: 'formal' },
      blocks: [
        { id: 'b1', role: 'date', text: '2026-11-28', evidenceIds: [], grounding: 'verified' },
        { id: 'b2', role: 'body', text: 'Requesting late registration.', evidenceIds: [], grounding: 'verified' },
      ],
    },
  });

  assert.match(systemPrompt, /NEVER copy or paraphrase meta-commands/);
  assert.match(systemPrompt, /Default Date \(use unless user specifies another date\)/);
  assert.match(userPrompt, /APPLY THE EDIT INSTRUCTION/);
  assert.match(userPrompt, /direction to follow, NOT prose to copy/);
  assert.equal(userPrompt.includes('USER BRIEF: "Original brief"'), false);
});

test('Zod profile validation: enforces required fullName, email, phone, and length bounds', () => {
  const valid = validateUserProfile({
    fullName: '  Ramesh Kumar Verma  ',
    email: ' ramesh@example.com ',
    phone: ' +91 98765 43210 ',
    address: ' Flat 302, Gurugram ',
    designation: ' Resident ',
    organization: ' RWA ',
  });
  assert.equal(valid.success, true);
  assert.equal(valid.data?.fullName, 'Ramesh Kumar Verma');
  assert.equal(valid.data?.email, 'ramesh@example.com');
  assert.deepEqual(valid.fieldErrors, {});
  assert.deepEqual(valid.warnings, {});

  // Empty optional contact/address fields are allowed but produce non-blocking warnings
  const minimal = validateUserProfile({
    fullName: 'Asha Devi',
    email: '',
    phone: '',
    address: '',
  });
  assert.equal(minimal.success, true);
  assert.ok(minimal.warnings.email);
  assert.ok(minimal.warnings.address);

  // Invalid inputs produce per-field Zod error messages
  const invalid = validateUserProfile({
    fullName: ' ',
    email: 'not-an-email',
    phone: '987654321',
    address: 'x'.repeat(501),
  });
  assert.equal(invalid.success, false);
  assert.equal(invalid.fieldErrors.fullName, 'Full name is required.');
  assert.match(invalid.fieldErrors.email || '', /valid email/i);
  assert.match(invalid.fieldErrors.phone || '', /10-digit phone number/i);
  assert.match(invalid.fieldErrors.address || '', /500 characters/i);

  assert.match(validateUserProfileField('fullName', 'A') || '', /at least 2 characters/i);
  assert.match(validateUserProfileField('phone', 'abc@12345') || '', /only include digits/i);
  assert.match(validateUserProfileField('phone', '+91 987654321') || '', /10-digit phone number/i);
  assert.equal(validateUserProfileField('phone', '9876543210'), undefined);
  assert.equal(validateUserProfileField('phone', '01123456789'), undefined);
  assert.match(validateUserProfileField('email', 'user@domain.c') || '', /valid email/i);
  assert.equal(validateUserProfileField('email', ''), undefined);

  const nearLimitWarnings = getUserProfileWarnings({
    fullName: 'Asha Devi',
    email: 'asha@example.com',
    phone: '',
    address: 'a'.repeat(480),
  });
  assert.equal(nearLimitWarnings.address, '20 characters remaining.');
});

test('Zod send-email validation: validates recipient email, subject, and body', () => {
  const invalid = validateSendEmail({
    to: 'invalid-email',
    subject: '   ',
    body: '',
  });
  assert.equal(invalid.success, false);
  assert.match(invalid.fieldErrors.to || '', /valid recipient email/i);
  assert.equal(invalid.fieldErrors.subject, 'Subject is required.');
  assert.equal(invalid.fieldErrors.body, 'Message body cannot be empty.');

  const valid = validateSendEmail({
    to: '  official@gov.in ',
    subject: ' RTI Application ',
    body: ' Please provide certified copies. ',
  });
  assert.equal(valid.success, true);
  assert.equal(valid.data?.to, 'official@gov.in');
  assert.equal(valid.data?.subject, 'RTI Application');
});

test('Zod document rename validation: enforces uniqueness, max length, and reserved characters', () => {
  const empty = validateDocumentTitle('   ', 'RTI Draft');
  assert.equal(empty.success, false);
  assert.match(empty.error || '', /cannot be empty/i);

  const same = validateDocumentTitle('  RTI Draft  ', 'RTI Draft');
  assert.equal(same.success, false);
  assert.match(same.error || '', /different/i);

  const badChars = validateDocumentTitle('Invoice: 2026/01*', 'RTI Draft');
  assert.equal(badChars.success, false);
  assert.match(badChars.error || '', /cannot contain/i);

  const tooLong = validateDocumentTitle('x'.repeat(161), 'RTI Draft');
  assert.equal(tooLong.success, false);
  assert.match(tooLong.error || '', /160 characters/i);

  const nearLimit = validateDocumentTitle('a'.repeat(150), 'RTI Draft');
  assert.equal(nearLimit.success, true);
  assert.equal(nearLimit.warning, '10 characters remaining.');
});

// ── 12. Anti-ZIP, Magic Bytes, PDF Page Inspection & Budgeted Multi-Doc ─────

function makeDeflatedZipBomb(): Uint8Array {
  const utf8 = new TextEncoder();
  const nameBytes = utf8.encode('document.md');
  const rawBytes = utf8.encode('A'.repeat(1_500_000)); // > 1 MB entry limit
  const compBytes = new Uint8Array(zlib.deflateRawSync(rawBytes));

  const local = new Uint8Array(30 + nameBytes.length + compBytes.length);
  const lv = new DataView(local.buffer);
  lv.setUint32(0, 0x04034b50, true);
  lv.setUint16(4, 20, true);
  lv.setUint16(8, 8, true); // deflate
  lv.setUint32(18, compBytes.length, true);
  lv.setUint32(22, rawBytes.length, true);
  lv.setUint16(26, nameBytes.length, true);
  local.set(nameBytes, 30);
  local.set(compBytes, 30 + nameBytes.length);

  const cd = new Uint8Array(46 + nameBytes.length);
  const cv = new DataView(cd.buffer);
  cv.setUint32(0, 0x02014b50, true);
  cv.setUint16(4, 20, true);
  cv.setUint16(6, 20, true);
  cv.setUint16(10, 8, true);
  cv.setUint32(20, compBytes.length, true);
  cv.setUint32(24, rawBytes.length, true);
  cv.setUint16(28, nameBytes.length, true);
  cv.setUint32(42, 0, true);
  cd.set(nameBytes, 46);

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, 1, true);
  ev.setUint16(10, 1, true);
  ev.setUint32(12, cd.length, true);
  ev.setUint32(16, local.length, true);

  const out = new Uint8Array(local.length + cd.length + eocd.length);
  out.set(local, 0);
  out.set(cd, local.length);
  out.set(eocd, local.length + cd.length);
  return out;
}

test('Magic-byte validator rejects ZIP/archive payloads (even renamed) and accepts PDF/PNG/JPEG/WebP', () => {
  const zipHeader = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
  const gzipHeader = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00]);
  const webpHeader = new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
  ]);
  const pdfHeader = new TextEncoder().encode('%PDF-1.7\n');

  const zipRes = inspectDocumentMagic(zipHeader);
  assert.equal(zipRes.valid, false);
  if (!zipRes.valid) assert.equal(zipRes.archiveKind, 'zip');

  const gzipRes = inspectDocumentMagic(gzipHeader);
  assert.equal(gzipRes.valid, false);
  if (!gzipRes.valid) assert.equal(gzipRes.archiveKind, 'gzip');

  assert.throws(() => validateFileMagic(zipHeader), /Archive files/);
  assert.equal(validateFileMagic(webpHeader), 'webp');
  assert.equal(validateFileMagic(pdfHeader), 'pdf');
});

test('PDF pre-flight detects page counts, rejects >10 page PDFs and encrypted PDFs', () => {
  const validFivePagePdf = new TextEncoder().encode(
    '%PDF-1.4\n1 0 obj << /Type /Pages /Count 5 /Kids [] >> endobj\n%%EOF',
  );
  const info5 = inspectPdfStructure(validFivePagePdf);
  assert.equal(info5.pageCount, 5);
  assert.equal(info5.encrypted, false);
  assert.equal(inspectPdfBeforeUpload(validFivePagePdf), 5);

  const hugePdf = new TextEncoder().encode(
    '%PDF-1.4\n1 0 obj << /Count 1500 /Type /Pages /Kids [] >> endobj\n%%EOF',
  );
  assert.equal(inspectPdfStructure(hugePdf).pageCount, 1500);
  assert.throws(() => inspectPdfBeforeUpload(hugePdf), /exceeding the maximum 10-page limit/);

  const encryptedPdf = new TextEncoder().encode(
    '%PDF-1.7\n1 0 obj << /Type /Pages /Count 2 >> endobj\ntrailer << /Encrypt 5 0 R >>',
  );
  assert.equal(inspectPdfStructure(encryptedPdf).encrypted, true);
  assert.throws(() => inspectPdfBeforeUpload(encryptedPdf), /encrypted PDFs are not supported/i);
});

test('Upstream ZIP unpacker blocks zip bombs and excessive entry counts while ignoring non-markdown entries', () => {
  const bombZip = makeDeflatedZipBomb();
  assert.throws(
    () => extractMarkdownFromVisionPayload(bombZip, 'application/zip'),
    /uncompressed size limit|decompression limit|ratio/i,
  );

  const manyEntries = Array.from({ length: MAX_ZIP_ENTRIES + 1 }, (_, i) => ({
    name: `p${i}.md`,
    content: 'hi',
  }));
  const tooManyZip = makeStoredZip(manyEntries);
  assert.throws(
    () => extractMarkdownFromVisionPayload(tooManyZip, 'application/zip'),
    /maximum entry limit/i,
  );

  const mixedZip = makeStoredZip([
    { name: '../secret.txt', content: 'should ignore' },
    { name: 'image.png', content: 'binary noise' },
    { name: 'page_1.md', content: 'Consumer ID: 88776655' },
  ]);
  const extracted = extractMarkdownFromVisionPayload(mixedZip, 'application/zip');
  assert.match(extracted, /Consumer ID: 88776655/);
  assert.equal(extracted.includes('should ignore'), false);
});

test('buildBudgetedDocumentContext keeps full text when under budget and ranks excerpts when over budget', () => {
  const shortReceipt = 'UPI Receipt TXN-5544 Amount ₹2,100 paid on 10 Nov 2026.';
  const longDocBody = Array.from({ length: 40 }, (_, i) =>
    i === 18
      ? 'CRITICAL DISPUTED CHARGE: Meter No. M-90210 billed ₹14,280 instead of ₹2,100.'
      : `Paragraph ${i + 1}: Routine municipal tariff schedule regulatory clause and terms.`,
  ).join('\n\n');

  const smallFit = buildBudgetedDocumentContext({
    queryText: 'electricity bill dispute',
    docs: [
      { id: 'd1', name: 'receipt.jpg', pages: 1, markdown: shortReceipt },
      { id: 'd2', name: 'bill.pdf', pages: 2, markdown: 'Header Consumer 101\nTotal ₹14,280' },
    ],
    tokenBudget: 2_000,
  });
  assert.equal(smallFit.usedExcerptSelection, false);
  assert.match(smallFit.formattedContext, /UPI Receipt TXN-5544/);

  const tightFit = buildBudgetedDocumentContext({
    queryText: 'disputed meter charge M-90210 ₹14,280',
    docs: [
      { id: 'd1', name: 'receipt.jpg', pages: 1, markdown: shortReceipt },
      { id: 'd2', name: 'dense_bill.pdf', pages: 8, markdown: longDocBody },
    ],
    tokenBudget: 350,
  });
  assert.equal(tightFit.usedExcerptSelection, true);
  assert.ok(estimateTokens(tightFit.formattedContext) <= 350);
  assert.match(tightFit.formattedContext, /TXN-5544/);
  assert.match(tightFit.formattedContext, /M-90210/);
});

test('Prompts include senderProfile fallback and attachment manifest for enclosures', () => {
  const understandPrompt = buildUnderstandUserPrompt({
    docTypeId: 'auto',
    customBrief: 'Complain about this inflated bill',
    segments: [],
    docs: [{ id: 'doc_1', name: 'bescom_bill.pdf', pages: 2, markdown: 'Consumer 998811 ₹14,000' }],
    inputLang: 'en-IN',
    senderProfile: {
      fullName: 'Asha Patel',
      email: 'asha@example.com',
      phone: '9876543210',
      address: 'Navrangpura, Ahmedabad',
    },
    draftingForSelf: true,
  });
  assert.match(understandPrompt, /<sender_profile>/);
  assert.match(understandPrompt, /Asha Patel/);

  const omittedWhenOnBehalf = buildUnderstandUserPrompt({
    docTypeId: 'auto',
    customBrief: 'Write for my uncle',
    segments: [],
    docs: [],
    inputLang: 'en-IN',
    senderProfile: { fullName: 'Asha Patel' },
    draftingForSelf: false,
  });
  assert.equal(omittedWhenOnBehalf.includes('<sender_profile>'), false);

  const { userPrompt: draftPrompt } = buildDraftPrompt({
    caseState: {
      caseId: 'c_encl',
      docType: 'billing_dispute',
      docTypeSource: 'auto',
      params: {},
      inputLang: 'en-IN',
      segments: [],
      customBrief: 'Dispute overbilled amount',
      evidence: [],
      docs: [
        { id: 'd1', name: 'electricity_bill_nov.pdf', pages: 2, markdown: 'Amount Due: ₹14,000' },
        { id: 'd2', name: 'upi_receipt.jpg', pages: 1, markdown: 'Paid ₹2,100' },
      ],
      facts: [],
      missing: [],
      contacts: [],
      round: 0,
    },
    letterLang: 'en-IN',
    tone: { id: 'formal' },
    params: {},
    today: '2026-11-29',
  });
  assert.match(draftPrompt, /ATTACHED DOCUMENTS/);
  assert.match(draftPrompt, /electricity_bill_nov\.pdf \(2 pages\)/);
  assert.match(draftPrompt, /upi_receipt\.jpg \(1 page\)/);
  assert.match(draftPrompt, /ATTACHMENT CONTEXT:/);
});

test('Prompts enforce structured recipient name/designation, full closing signature, and per-type standards', () => {
  const understandSys = buildUnderstandSystemPrompt({ docTypeId: 'auto' });
  assert.match(understandSys, /"name"\?: string, "designation"\?: string/);

  const { systemPrompt: letterSys, userPrompt: letterUser } = buildDraftPrompt({
    caseState: {
      caseId: 'c_std_letter',
      docType: 'grievance',
      docTypeSource: 'user',
      params: {},
      inputLang: 'en-IN',
      segments: [],
      customBrief: 'Complaint to Rajesh Kumar, Grievance Officer',
      evidence: [],
      docs: [],
      facts: [],
      missing: [],
      contacts: [],
      recipientHint: {
        raw: 'Rajesh Kumar, Grievance Officer, Metro Water Board',
        name: 'Rajesh Kumar',
        designation: 'Grievance Officer',
        org: 'Metro Water Board',
      },
      round: 0,
    },
    letterLang: 'en-IN',
    tone: { id: 'formal' },
    params: {},
    today: '2026-11-29',
  });

  assert.match(letterSys, /Never leave just "Yours faithfully," without the sender's name/);
  assert.match(letterSys, /Recipient Person's Name and\/or Official Designation/);
  assert.match(letterUser, /Recipient Person Name: "Rajesh Kumar"/);
  assert.match(letterUser, /Recipient Designation \/ Title: "Grievance Officer"/);

  const { systemPrompt: emailSys } = buildDraftPrompt({
    caseState: {
      caseId: 'c_std_email',
      docType: 'job_application',
      docTypeSource: 'user',
      params: {},
      inputLang: 'en-IN',
      segments: [],
      customBrief: 'Applying to Priya Nair for Backend Engineer',
      evidence: [],
      docs: [],
      facts: [],
      missing: [],
      contacts: [],
      round: 0,
    },
    letterLang: 'en-IN',
    tone: { id: 'professional' },
    params: {},
    today: '2026-11-29',
  });

  assert.match(emailSys, /Never leave just the sign-off without the sender's name/);
  assert.match(emailSys, /Never include the sender's own email address in an email signature/i);
  assert.match(emailSys, /Address the recipient directly by name\/title when known/);
  assert.match(emailSys, /Structure: \(1\) Opening naming the exact position/);
});

test('buildPdfFromJpegPages produces a valid multi-page PDF 1.4 binary with exact xref offsets', async () => {
  const { buildPdfFromJpegPages } = await import('../src/lib/pdf.ts');
  const fakeJpeg1 = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
  const fakeJpeg2 = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x11, 0xff, 0xd9]);

  const pdfBytes = buildPdfFromJpegPages([
    { jpegBytes: fakeJpeg1, width: 1191, height: 1684 },
    { jpegBytes: fakeJpeg2, width: 1191, height: 1684 },
  ]);

  const ascii = new TextDecoder('latin1').decode(pdfBytes);
  assert.ok(ascii.startsWith('%PDF-1.4\n'), 'Must start with PDF 1.4 header');
  assert.ok(ascii.includes('/Type /Catalog /Pages 2 0 R'), 'Must include Catalog');
  assert.ok(ascii.includes('/Type /Pages /Kids [3 0 R 6 0 R] /Count 2'), 'Must include 2 pages');
  assert.ok(ascii.includes('/Filter /DCTDecode'), 'Must embed JPEG XObjects');
  assert.ok(ascii.includes('xref\n0 9\n'), 'Must include 9-entry xref table');
  assert.ok(ascii.trimEnd().endsWith('%%EOF'), 'Must end with %%EOF');

  // Verify startxref offset points to "xref"
  const startxrefMatch = ascii.match(/startxref\n(\d+)\n%%EOF/);
  assert.ok(startxrefMatch, 'Must contain startxref offset');
  const xrefOffset = Number(startxrefMatch![1]);
  assert.equal(ascii.slice(xrefOffset, xrefOffset + 4), 'xref');
});

test('UnderstandLlmOutputSchema & WebSearchPlanSchema normalize partial/null fields safely', async () => {
  const { UnderstandLlmOutputSchema } = await import('../src/server/prompts/understand.ts');
  const { WebSearchPlanSchema } = await import('../src/server/search/planner.ts');

  const emptyHintParsed = UnderstandLlmOutputSchema.parse({
    detectedDocTypeId: 'general_email',
    extractedFacts: [],
    missingFacts: [],
    recipientHint: {},
  });
  assert.equal(emptyHintParsed.recipientHint, undefined);

  const partialHintParsed = UnderstandLlmOutputSchema.parse({
    detectedDocTypeId: 'internship_email',
    extractedFacts: [],
    missingFacts: [],
    recipientHint: { name: 'Dr. Sanjeev Sharma', designation: 'HOD CSE', dept: null },
  });
  assert.equal(partialHintParsed.recipientHint?.org, 'Dr. Sanjeev Sharma');
  assert.equal(partialHintParsed.recipientHint?.raw, 'Dr. Sanjeev Sharma, HOD CSE');
  assert.equal(partialHintParsed.recipientHint?.dept, undefined);

  const planParsed = WebSearchPlanSchema.parse({
    needsSearch: true,
    queries: ['IIIT Pune CSE HOD current'],
    targetEntity: null,
  });
  assert.equal(planParsed.needsSearch, true);
  assert.equal(planParsed.targetEntity, undefined);
});

test('BYOK crypto: encryptSecret / decryptSecret round-trip and maskApiKey', async () => {
  const { encryptSecret, decryptSecret, maskApiKey } = await import('../src/server/providers/crypto.ts');
  const secret = 'sk-proj-test-key-1234567890abcdef';
  const encrypted = encryptSecret(secret);
  assert.notEqual(encrypted.data, secret);
  assert.equal(decryptSecret(encrypted), secret);
  assert.equal(maskApiKey(secret), 'sk-p••••cdef');
  assert.equal(maskApiKey('short'), '••••••••');
  assert.equal(maskApiKey(''), null);
});

test('Providers catalog: context windows resolve across Gemini, OpenAI, DeepSeek, and Sarvam', async () => {
  const { getKnownModelContextWindow } = await import('../src/config/providers.ts');
  assert.equal(getKnownModelContextWindow('gemini-2.5-flash'), 1_000_000);
  assert.equal(getKnownModelContextWindow('gpt-4o-mini'), 128_000);
  assert.equal(getKnownModelContextWindow('deepseek-chat'), 64_000);
  assert.equal(getKnownModelContextWindow('sarvam-105b-conversations'), 32_000);
});

test('Token efficiency: deterministic command shortcuts, target role inference, and block patch merging', async () => {
  const { tryDeterministicCommand, inferTargetRolesFromInstruction } = await import('../src/server/command.ts');
  const { mergePatchedDraftBlocks } = await import('../src/server/draft.ts');
  const { buildDraftPrompt } = await import('../src/server/prompts/draft.ts');

  assert.deepEqual(tryDeterministicCommand('Undo last change'), { intent: 'UNDO' });
  assert.deepEqual(tryDeterministicCommand('Export PDF!'), { intent: 'EXPORT' });
  assert.deepEqual(tryDeterministicCommand('Translate to Hindi'), {
    intent: 'TRANSLATE',
    targetLang: 'hi-IN',
  });
  assert.equal(tryDeterministicCommand('Change the date to 15 December'), null);

  assert.deepEqual(inferTargetRolesFromInstruction('Change the date to 15 December'), ['date']);
  assert.deepEqual(inferTargetRolesFromInstruction('Rewrite everything from scratch'), []);

  const existing = [
    { id: 'b1', role: 'date' as const, text: '01 Dec 2026', evidenceIds: [], grounding: 'verified' as const },
    { id: 'b2', role: 'body' as const, text: 'Original body', evidenceIds: ['e1'], grounding: 'verified' as const },
    { id: 'b3', role: 'disclaimer' as const, text: 'Legal note', evidenceIds: [], grounding: 'verified' as const, locked: true },
  ];
  const patched = [
    { id: 'b_new', role: 'date' as const, text: '15 Dec 2026', evidenceIds: [], grounding: 'verified' as const },
  ];
  const merged = mergePatchedDraftBlocks(existing, patched);
  assert.equal(merged.blocks[0].text, '15 Dec 2026');
  assert.equal(merged.blocks[1].id, 'b2');
  assert.equal(merged.blocks[1].text, 'Original body');
  assert.equal(merged.blocks[2].locked, true);
  assert.deepEqual(merged.changedBlockIds, ['b_new']);

  const { userPrompt } = buildDraftPrompt({
    caseState: {
      caseId: 'c1',
      docType: 'grievance',
      inputLang: 'en-IN',
      segments: [],
      docs: [{ id: 'd1', name: 'bill.pdf', pages: 1, markdown: 'SECRET_ATTACHMENT_TEXT' }],
      facts: [{ key: 'ref', label: 'Ref', value: 'REF-1', status: 'confirmed', evidenceIds: [] }],
      evidence: [],
      missingFacts: [],
      conflicts: [],
      contacts: [],
      round: 0,
    },
    letterLang: 'en-IN',
    tone: { id: 'formal' },
    params: {},
    today: '2026-12-05',
    instruction: 'Change the date to 15 December 2026',
    currentDraft: {
      caseId: 'c1',
      version: 1,
      lang: 'en-IN',
      docType: 'grievance',
      layout: 'letter',
      tone: { id: 'formal' },
      blocks: existing,
    },
    senderProfile: { fullName: 'Asha Devi', email: 'asha@example.com' },
  });
  assert.ok(!userPrompt.includes('SECRET_ATTACHMENT_TEXT'), 'Simple date edit must omit attachment context');
  assert.ok(!userPrompt.includes('SENDER PROFILE'), 'Simple date edit must omit sender profile');
  assert.ok(!userPrompt.includes('Original body'), 'Targeted date edit must omit unaffected body block');
});
