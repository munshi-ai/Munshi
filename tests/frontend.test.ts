/**
 * Frontend unit & integration tests.
 * Run with: node --loader ./scripts/loader.mjs --experimental-strip-types tests/frontend.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildMailtoUrl, buildGmailUrl } from '../src/lib/mailto.ts';
import { computeWordDiff } from '../src/lib/diff.ts';
import { t } from '../src/lib/i18n.ts';
import { getDocType, docTypes, categories } from '../src/config/doctypes.ts';
import { getTone, tones } from '../src/config/tones.ts';
import {
  computeSwappedLanguagePair,
  getLanguage,
  languages,
  resolveDisplayedOutputLang,
} from '../src/config/languages.ts';
import {
  getDraftTitle,
  getLocalizedBlockLabel,
  getUnfilledBlankSlots,
  hasExistingSubjectPrefix,
  stripSubjectPrefix,
} from '../src/lib/document-blocks.ts';
import { useMunshiStore } from '../src/store/useMunshiStore.ts';
import { MunshiApiClient } from '../src/lib/api-client.ts';
import { ROUTES, getEditorHref, resolveViewFromPathname } from '../src/lib/routes.ts';
import type { CaseDetail, Draft } from '../src/contracts/index.ts';
import {
  validateDocumentFile,
  MAX_ATTACHMENTS_PER_CASE,
  MAX_TOTAL_BATCH_BYTES,
  MAX_TOTAL_PAGES_PER_CASE,
} from '../src/lib/document-validation.ts';
import {
  applyValidatedBatchAdditions,
  clearOcrResultCache,
  computeBatchSummary,
  getFileFingerprint,
  setCachedOcrResult,
  summarizeProcessedAttachments,
  type StagedAttachment,
} from '../src/lib/attachment-queue.ts';

test('Mailto builder: creates standard URL when under length limit', async () => {
  const result = await buildMailtoUrl({
    to: 'official@gov.in',
    subject: 'RTI Application',
    body: 'Please provide certified copies.',
  });

  assert.equal(result.type, 'full');
  assert.equal(result.isTruncated, false);
  assert.ok(result.url.includes('mailto:official%40gov.in'));
  assert.ok(result.url.includes('RTI%20Application'));
});

test('Mailto builder: falls back to clipboard when URI exceeds 1900 chars (Indic unicode)', async () => {
  const longIndicBody = 'बिजली का बिल गलत आया है, कृपया सुधार करें। '.repeat(50);
  const result = await buildMailtoUrl({
    to: 'care@torrentpower.com',
    subject: 'Billing Grievance',
    body: longIndicBody,
  });

  assert.equal(result.type, 'clipboard_fallback');
  assert.equal(result.isTruncated, true);
  assert.ok(result.url.length <= 1900);
});

test('Gmail URL builder: properly formats web compose parameters', async () => {
  const result = await buildGmailUrl({
    to: 'recruiter@tech.com',
    subject: 'Internship Application',
    body: 'Hello, please find my application attached.',
  });

  assert.ok(result.url.startsWith('https://mail.google.com/mail/?view=cm&fs=1'));
  assert.ok(result.url.includes('to=recruiter%40tech.com'));
});

test('Diff algorithm: detects word additions, deletions, and unchanged text', () => {
  const oldText = 'I request you to solve this on Tuesday.';
  const newText = 'I request you to urgently solve this on Monday.';

  const diff = computeWordDiff(oldText, newText);
  const added = diff.filter((d) => d.type === 'added').map((d) => d.value.trim());
  const removed = diff.filter((d) => d.type === 'removed').map((d) => d.value.trim());

  assert.ok(added.includes('urgently'));
  assert.ok(added.includes('Monday.'));
  assert.ok(removed.includes('Tuesday.'));
});

test('i18n: retrieves translated messages and performs variable substitution', () => {
  const enTitle = t('app.title', 'en-IN');
  assert.equal(enTitle, 'Munshi');

  const hiTitle = t('app.title', 'hi-IN');
  assert.ok(hiTitle.includes('मुंशी'));

  const withParam = t('document.tone_chip', 'en-IN', { tone: 'Firm' });
  assert.equal(withParam, 'Tone: Firm');
});

test('Config integration: verifies all 6 categories and writing types', () => {
  assert.equal(categories.length, 6);
  assert.ok(docTypes.length >= 15);

  const grievance = getDocType('grievance');
  assert.ok(grievance);
  assert.equal(grievance.grounding, 'strict');
  assert.equal(grievance.layout, 'letter');
  assert.equal(grievance.disclaimer, true);
  assert.equal(grievance.sendable, true);

  const poem = getDocType('poem');
  assert.ok(poem);
  assert.equal(poem.grounding, 'creative');
  assert.equal(poem.layout, 'verse');
  assert.equal(poem.sendable, false);
});

test('Zustand store: manages draft version history, undo, and redo', () => {
  const store = useMunshiStore.getState();
  store.resetNewCase();

  const draft1: Draft = {
    caseId: 'case_1',
    version: 1,
    lang: 'en-IN',
    docType: 'general_email',
    layout: 'email',
    tone: { id: 'formal' },
    blocks: [{ id: 'b1', role: 'body', text: 'Initial draft version', evidenceIds: [], grounding: 'verified' }],
  };

  const draft2: Draft = {
    ...draft1,
    version: 2,
    blocks: [{ id: 'b1', role: 'body', text: 'Edited draft version', evidenceIds: [], grounding: 'verified' }],
  };

  store.setDraft(draft1, true);
  store.setDraft(draft2, true);

  assert.equal(useMunshiStore.getState().draft?.version, 2);

  store.undoDraft();
  assert.equal(useMunshiStore.getState().draft?.version, 1);
  assert.equal(useMunshiStore.getState().draft?.blocks[0].text, 'Initial draft version');

  store.redoDraft();
  assert.equal(useMunshiStore.getState().draft?.version, 2);
  assert.equal(useMunshiStore.getState().draft?.blocks[0].text, 'Edited draft version');
});

test('Zustand store: resets new case while strictly keeping preferences', () => {
  const store = useMunshiStore.getState();
  store.setPrefs({ uiLang: 'hi-IN', dictationLang: 'gu-IN', tone: { id: 'persuasive' } });

  store.setCaseState({
    caseId: 'case_temp',
    docType: 'grievance',
    docTypeSource: 'user',
    params: {},
    inputLang: 'hi-IN',
    segments: [],
    evidence: [],
    docs: [],
    facts: [{ key: 'f1', label: 'L', value: 'V', evidenceIds: [], confidence: 1, status: 'confirmed' }],
    missing: [],
    contacts: [],
    round: 0,
  });

  store.resetNewCase();

  const state = useMunshiStore.getState();
  assert.equal(state.caseState, null);
  assert.equal(state.draft, null);
  // Prefs must be retained!
  assert.equal(state.prefs.uiLang, 'hi-IN');
  assert.equal(state.prefs.dictationLang, 'gu-IN');
  assert.deepEqual(state.prefs.tone, { id: 'persuasive' });
});

test('Zustand store: initial state defaults safely for SSR hydration and marks isHydrated on rehydrate', () => {
  const store = useMunshiStore.getState();
  assert.equal(typeof store.isHydrated, 'boolean');
  store.rehydrate();
  assert.equal(useMunshiStore.getState().isHydrated, true);
});

test('Zustand store: in-place block editing updates draft and commits to undo history', () => {
  const store = useMunshiStore.getState();
  store.resetNewCase();

  const initialDraft: Draft = {
    caseId: 'case_edit_test',
    version: 1,
    lang: 'gu-IN',
    docType: 'grievance',
    layout: 'letter',
    tone: { id: 'formal' },
    blocks: [
      { id: 'blk_subj', role: 'subject', text: 'પ્રારંભિક વિષય', evidenceIds: [], grounding: 'verified' },
      { id: 'blk_body', role: 'body', text: 'પ્રારંભિક લખાણ', evidenceIds: [], grounding: 'verified' },
    ],
  };

  store.setDraft(initialDraft, true);
  assert.equal(useMunshiStore.getState().draft?.blocks[0].text, 'પ્રારંભિક વિષય');

  // Direct in-place editing while typing
  store.updateDraftBlock('blk_subj', 'સુધારેલ વિષય');
  assert.equal(useMunshiStore.getState().draft?.blocks[0].text, 'સુધારેલ વિષય');

  // Committing edit (on blur) pushes a new version to history
  store.commitDraftBlockEdit('blk_subj', 'સુધારેલ વિષય');
  assert.equal(useMunshiStore.getState().draft?.version, 2);

  // Undo reverts in-place edit
  store.undoDraft();
  assert.equal(useMunshiStore.getState().draft?.blocks[0].text, 'પ્રારંભિક વિષય');

  // Redo re-applies in-place edit
  store.redoDraft();
  assert.equal(useMunshiStore.getState().draft?.blocks[0].text, 'સુધારેલ વિષય');
});

test('i18n: catalog coverage for all 11 languages supported by Munshi', () => {
  const allLangs = [
    'en-IN',
    'hi-IN',
    'bn-IN',
    'gu-IN',
    'kn-IN',
    'ml-IN',
    'mr-IN',
    'or-IN',
    'pa-IN',
    'ta-IN',
    'te-IN',
  ];

  for (const lang of allLangs) {
    const title = t('app.title', lang);
    assert.ok(title.length > 0, `Title missing for ${lang}`);
    const newDraft = t('nav.new_draft', lang);
    assert.ok(newDraft.length > 0, `nav.new_draft missing for ${lang}`);
    const settings = t('settings.title', lang);
    assert.ok(settings.length > 0, `settings.title missing for ${lang}`);
    const heroTitle = t('home.hero_title', lang);
    assert.ok(heroTitle.length > 0, `home.hero_title missing for ${lang}`);
  }
});

test('Editor Consultation flow: asks follow-up questions before artifact drafting', () => {
  useMunshiStore.getState().resetNewCase();

  // Simulate prompt input resulting in understand output with follow-up questions
  useMunshiStore.getState().setCaseState({
    caseId: 'case_flow_test',
    docType: 'grievance',
    docTypeSource: 'user',
    params: {},
    inputLang: 'hi-IN',
    segments: [],
    evidence: [],
    docs: [],
    facts: [{ key: 'department', label: 'Department', value: 'Electricity Board', evidenceIds: [], confidence: 1, status: 'confirmed' }],
    missing: [
      { key: 'consumer_id', label: 'Consumer Number', question: 'What is your electricity meter or consumer ID?', required: true },
      { key: 'billed_amount', label: 'Disputed Bill Amount', question: 'What was the disputed amount charged on your bill?', required: false },
    ],
    contacts: [],
    round: 0,
  });

  // Draft should be null initially before user moves forward
  assert.equal(useMunshiStore.getState().draft, null);

  // User has follow-up questions available
  const state = useMunshiStore.getState().caseState;
  assert.ok(state);
  assert.equal(state.missing.length, 2);
  assert.equal(state.missing[0].key, 'consumer_id');
});

test('Document & Bill attachment flow: integrates attached docs into case state', () => {
  useMunshiStore.getState().resetNewCase();

  const sampleDoc = {
    id: 'doc_bill_test',
    name: 'electricity_bill_nov.pdf',
    pages: 1,
    markdown: '### Utility Bill\n- **Amount Due**: ₹14,280\n- **Consumer ID**: 10492847291',
  };

  useMunshiStore.getState().setCaseState({
    caseId: 'case_bill_attached',
    docType: 'billing_dispute',
    docTypeSource: 'user',
    params: { consumer_id: '10492847291', amount: '14280' },
    inputLang: 'hi-IN',
    segments: [{ id: 'seg_1', text: 'Bill is inflated', startMs: 0, endMs: 0, lang: 'hi-IN' }],
    evidence: [{ id: 'ev_1', kind: 'document', docId: sampleDoc.id, snippet: 'Amount Due: ₹14,280' }],
    docs: [sampleDoc],
    facts: [{ key: 'amount', label: 'Amount', value: '14280', evidenceIds: ['ev_1'], confidence: 1, status: 'confirmed' }],
    missing: [],
    contacts: [],
    round: 0,
  });

  const state = useMunshiStore.getState().caseState;
  assert.ok(state);
  assert.equal(state.docs.length, 1);
  assert.equal(state.docs[0].name, 'electricity_bill_nov.pdf');
  assert.equal(state.docType, 'billing_dispute');
});

test('LanguagePair swap logic: swaps input and output cleanly and handles auto-detect gracefully', () => {
  const store = useMunshiStore.getState();
  store.resetNewCase();
  store.setPrefs({ dictationLang: 'gu-IN', letterLang: 'en-IN' });

  // Case 1: gu-IN <-> en-IN direct swap
  const res1 = computeSwappedLanguagePair('gu-IN', 'en-IN', 'gu');
  assert.equal(res1.nextInput, 'en-IN');
  assert.equal(res1.nextOutput, 'gu-IN');

  // Case 2: auto <-> gu-IN (Indic output)
  const res2 = computeSwappedLanguagePair('auto', 'gu-IN', 'gu');
  assert.equal(res2.nextInput, 'gu-IN');
  assert.equal(res2.nextOutput, 'en-IN');

  // Case 3: auto <-> en-IN (English output)
  const res3 = computeSwappedLanguagePair('auto', 'en-IN', 'gu');
  assert.equal(res3.nextInput, 'en-IN');
  assert.equal(res3.nextOutput, 'gu-IN');

  // Case 4: identical input & output flips to opposite script
  const res4 = computeSwappedLanguagePair('en-IN', 'en-IN', 'hi');
  assert.equal(res4.nextInput, 'en-IN');
  assert.equal(res4.nextOutput, 'hi-IN');

  // Case 5: 'same' output normalizes safely instead of leaking 'same' into input language
  const res5 = computeSwappedLanguagePair('auto', 'same', 'gu');
  assert.equal(res5.nextInput, 'en-IN');
  assert.equal(res5.nextOutput, 'gu-IN');
});

test('Output language selector & store defaults: Home displays actual output preference and Editor follows draft.lang', () => {
  useMunshiStore.getState().rehydrate();
  const rehydratedPrefs = useMunshiStore.getState().prefs;
  assert.equal(rehydratedPrefs.dictationLang, 'auto');
  assert.equal(rehydratedPrefs.letterLang, 'en-IN');

  // Home reflects explicit preference without silently disguising 'same' as 'en-IN'
  assert.equal(resolveDisplayedOutputLang('home', undefined, 'en-IN'), 'en-IN');
  assert.equal(resolveDisplayedOutputLang('home', undefined, 'same'), 'same');
  assert.equal(resolveDisplayedOutputLang('home', 'gu-IN', 'en-IN'), 'en-IN');

  // Editor always reflects the active draft's language so user can translate/rewrite freely
  assert.equal(resolveDisplayedOutputLang('editor', 'gu-IN', 'en-IN'), 'gu-IN');
  assert.equal(resolveDisplayedOutputLang('editor', 'hi-IN', 'same'), 'hi-IN');
});

test('Drag and drop document validation: gracefully validates supported types and file sizes', () => {
  // Valid PDF
  const validPdf = validateDocumentFile({ name: 'electricity_bill.pdf', size: 1024 * 1024, type: 'application/pdf' });
  assert.equal(validPdf.valid, true);

  // Valid PNG
  const validPng = validateDocumentFile({ name: 'meter_photo.png', size: 500 * 1024, type: 'image/png' });
  assert.equal(validPng.valid, true);

  // Valid WebP
  const validWebp = validateDocumentFile({ name: 'ration_card.webp', size: 2 * 1024 * 1024, type: 'image/webp' });
  assert.equal(validWebp.valid, true);

  // Valid JPG (by extension even if type header omitted)
  const validJpg = validateDocumentFile({ name: 'CONSUMER_BILL.JPG', size: 800 * 1024 });
  assert.equal(validJpg.valid, true);

  // Unsupported file format (.docx, .zip, .exe)
  const invalidDocx = validateDocumentFile({ name: 'notes.docx', size: 50 * 1024, type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  assert.equal(invalidDocx.valid, false);
  assert.ok(invalidDocx.error?.includes('Unsupported .docx'));

  const invalidZip = validateDocumentFile({ name: 'archive.zip', size: 100 * 1024, type: 'application/zip' });
  assert.equal(invalidZip.valid, false);
  assert.ok(invalidZip.error?.includes('Unsupported .zip'));

  // Oversized file (> 15 MB)
  const oversized = validateDocumentFile({ name: 'huge_scan.pdf', size: 16 * 1024 * 1024, type: 'application/pdf' });
  assert.equal(oversized.valid, false);
  assert.ok(oversized.error?.includes('too large (16.0 MB)'));

  // Empty file (0 bytes)
  const empty = validateDocumentFile({ name: 'empty.pdf', size: 0, type: 'application/pdf' });
  assert.equal(empty.valid, false);
  assert.ok(empty.error?.includes('empty (0 bytes)'));
});

test('Document helpers: prefix detection, localized labels, title, and slot scanning', () => {
  // Existing prefixes should be detected
  assert.equal(hasExistingSubjectPrefix('Subject: Late Registration'), true);
  assert.equal(hasExistingSubjectPrefix('विषय: चिकित्सा अवकाश हेतु'), true);
  assert.equal(hasExistingSubjectPrefix('વિષય: વિલંબ નોંધણી બાબત'), true);
  assert.equal(hasExistingSubjectPrefix('Subject - Leave Application'), true);

  // Unprefixed text should return false
  assert.equal(hasExistingSubjectPrefix('Permission for late registration exceeding seven days'), false);
  assert.equal(hasExistingSubjectPrefix('પ્રારંભિક વિષય'), false);
  assert.equal(hasExistingSubjectPrefix('विद्युत बिल में सुधार'), false);

  assert.equal(stripSubjectPrefix('Subject: Billing Dispute'), 'Billing Dispute');
  assert.equal(getLocalizedBlockLabel('subject', 'or-IN'), 'ବିଷୟ');
  assert.equal(getLocalizedBlockLabel('enclosures', 'hi-IN'), 'संलग्नक');

  const sampleDraft: Draft = {
    caseId: 'c_helpers',
    version: 1,
    lang: 'en-IN',
    docType: 'grievance',
    layout: 'letter',
    tone: { id: 'formal' },
    blocks: [
      { id: 'b1', role: 'subject', text: 'Subject: Meter Check for [Consumer ID]', evidenceIds: [], grounding: 'verified' },
      { id: 'b2', role: 'body', text: 'Please inspect [Meter Number] before [Date].', evidenceIds: [], grounding: 'verified' },
    ],
  };

  assert.equal(getDraftTitle(sampleDraft, 'Fallback'), 'Meter Check for [Consumer ID]');
  assert.deepEqual(getUnfilledBlankSlots(sampleDraft), ['[Consumer ID]', '[Meter Number]', '[Date]']);
});

test('Document layout: Dynamic block rendering preserves all non-header roles without dropping content', () => {
  const sampleBlocks = [
    { id: 'b_title', role: 'title', text: 'FORM 1 — RTI APPLICATION' },
    { id: 'b_sender', role: 'sender', text: 'Rajesh Sharma' },
    { id: 'b_date', role: 'date', text: '23 November 2026' },
    { id: 'b_recipient', role: 'recipient', text: 'Public Information Officer' },
    { id: 'b_heading', role: 'heading', text: 'Particulars of Information' },
    { id: 'b_body1', role: 'body', text: 'Point 1 details...' },
    { id: 'b_body2', role: 'body', text: 'Point 2 details...' },
    { id: 'b_enclosures', role: 'enclosures', text: 'Application fee receipt' },
  ];

  // Header blocks
  const sender = sampleBlocks.find((b) => b.role === 'sender');
  const date = sampleBlocks.find((b) => b.role === 'date');
  assert.ok(sender && date);

  // Sequential blocks filter out sender & date so all other blocks are preserved
  const sequential = sampleBlocks.filter((b) => b.role !== 'sender' && b.role !== 'date');
  assert.equal(sequential.length, 6);
  assert.deepEqual(sequential.map((b) => b.role), [
    'title',
    'recipient',
    'heading',
    'body',
    'body',
    'enclosures',
  ]);
});

test('Draft lifecycle: refresh rehydrate always lands on home page', () => {
  const store = useMunshiStore.getState();
  store.resetNewCase();

  // Even if a draft is set, rehydrate must always set activeView to 'home'
  store.setDraft({
    caseId: 'case_landing_test',
    version: 1,
    lang: 'en-IN',
    docType: 'grievance',
    layout: 'letter',
    tone: { id: 'formal' },
    blocks: [{ id: 'b1', role: 'body', text: 'Landing test', evidenceIds: [], grounding: 'verified' }],
  }, true);

  assert.equal(useMunshiStore.getState().activeView, 'editor');

  // Trigger rehydrate (simulating page reload)
  store.rehydrate();
  assert.equal(useMunshiStore.getState().activeView, 'home', 'Should land on home on page refresh');
});

test('Draft lifecycle: closeActiveDraft, openSavedDraft, and deleteSavedDraft manage state cleanly', () => {
  const store = useMunshiStore.getState();
  store.resetNewCase();

  const sampleDraft: Draft = {
    caseId: 'case_mgmt_test_1',
    version: 1,
    lang: 'en-IN',
    docType: 'official_letter',
    layout: 'letter',
    tone: { id: 'formal' },
    blocks: [
      { id: 'b_sub', role: 'subject', text: 'Subject: Application for Leave', evidenceIds: [], grounding: 'verified' },
      { id: 'b_body', role: 'body', text: 'Respected Sir, please grant leave.', evidenceIds: [], grounding: 'verified' },
    ],
  };

  // Open / Save draft
  store.setDraft(sampleDraft, true);
  assert.equal(useMunshiStore.getState().draft?.caseId, 'case_mgmt_test_1');

  // Explicit save updates lastSavedAt
  const saved = store.saveCurrentDraft();
  assert.equal(saved, true);
  assert.ok(useMunshiStore.getState().lastSavedAt instanceof Date);

  // Close active draft
  store.closeActiveDraft();
  assert.equal(useMunshiStore.getState().draft, null);
  assert.equal(useMunshiStore.getState().lastSavedAt, null);
  assert.equal(useMunshiStore.getState().activeView, 'home');

  // Open saved draft
  const savedDoc = {
    id: 'case_mgmt_test_1',
    title: 'Subject: Application for Leave',
    docType: 'official_letter',
    layout: 'letter',
    lang: 'en-IN',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    wordCount: 10,
    draft: sampleDraft,
  };

  store.openSavedDraft(savedDoc);
  assert.equal(useMunshiStore.getState().draft?.caseId, 'case_mgmt_test_1');
  assert.equal(useMunshiStore.getState().activeView, 'editor');

  // Delete saved draft
  store.deleteSavedDraft('case_mgmt_test_1');
  assert.equal(useMunshiStore.getState().draft, null, 'Active draft should be closed when deleted');
  assert.equal(useMunshiStore.getState().activeView, 'home');
});

test('Dynamic greetings & rotating examples: i18n interpolation and cycling', () => {
  // Test greeting with username interpolation across languages
  const personalizedEn = t('home.greeting_user_morning', 'en-IN', { name: 'Harsh' });
  assert.ok(personalizedEn.includes('Harsh'), 'English personalized greeting must include user name');

  const personalizedHi = t('home.greeting_user_morning', 'hi-IN', { name: 'हर्ष' });
  assert.ok(personalizedHi.includes('हर्ष'), 'Hindi personalized greeting must include user name');

  const personalizedGu = t('home.greeting_user_morning', 'gu-IN', { name: 'હર્ષ' });
  assert.ok(personalizedGu.includes('હર્ષ'), 'Gujarati personalized greeting must include user name');

  // Verify all 5 rotating placeholder examples exist and return valid strings
  for (let i = 1; i <= 5; i++) {
    const key = `home.input_placeholder_${i}`;
    const enText = t(key, 'en-IN');
    const hiText = t(key, 'hi-IN');
    const guText = t(key, 'gu-IN');

    assert.ok(enText.length > 20, `English placeholder ${i} should be populated`);
    assert.ok(hiText.length > 20, `Hindi placeholder ${i} should be populated`);
    assert.ok(guText.length > 20, `Gujarati placeholder ${i} should be populated`);
  }
});

test('Onboarding gate & saveUserProfile: enforces non-optional fullName and tracks profile load state', async () => {
  const store = useMunshiStore.getState();

  store.setAuthSession({
    id: 'user_onboard_1',
    name: 'Test User',
    email: 'test@example.com',
    image: null,
  });
  assert.equal(useMunshiStore.getState().authStatus, 'authenticated');
  assert.equal(useMunshiStore.getState().isProfileLoaded, false);

  // Whitespace-only fullName must be rejected
  const rejected = await store.saveUserProfile({
    fullName: '   ',
    email: 'test@example.com',
    phone: '',
    address: '',
  });
  assert.equal(rejected, false, 'Whitespace-only fullName must fail validation');

  // Invalid email or phone must also be rejected by Zod schema validation
  const rejectedEmail = await store.saveUserProfile({
    fullName: 'Test User',
    email: 'invalid-email',
    phone: '',
    address: '',
  });
  assert.equal(rejectedEmail, false, 'Invalid email must fail Zod validation');

  const rejectedPhone = await store.saveUserProfile({
    fullName: 'Test User',
    email: 'test@example.com',
    phone: '987654321',
    address: '',
  });
  assert.equal(rejectedPhone, false, '9-digit phone must fail Zod validation');

  // Dark theme must be preserved when a new user signs in with an empty cloud profile
  store.setTheme('dark');
  assert.equal(useMunshiStore.getState().theme, 'dark');
  const origWindow = (globalThis as Record<string, unknown>).window;
  const origFetch = globalThis.fetch;
  try {
    (globalThis as Record<string, unknown>).window = {};
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/cases')) return Response.json({ cases: [] });
      if (url.includes('/api/me/profile')) {
        return Response.json({
          userProfile: { fullName: '', email: '', phone: '', address: '', designation: '', organization: '' },
          prefs: useMunshiStore.getState().prefs,
          theme: 'light',
          editorViewMode: 'single',
        });
      }
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    await store.loadCloudData();
    assert.equal(useMunshiStore.getState().theme, 'dark', 'New user onboarding should preserve local dark theme');
  } finally {
    globalThis.fetch = origFetch;
    if (origWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = origWindow;
    }
  }

  // Sign-out resets auth + profile state cleanly
  await store.signOutUser();
  assert.equal(useMunshiStore.getState().authStatus, 'unauthenticated');
  assert.equal(useMunshiStore.getState().isProfileLoaded, false);
  assert.equal(useMunshiStore.getState().userProfile.fullName, '');

  // Unauthenticated local profile save succeeds with valid trimmed data
  const savedLocal = await store.saveUserProfile({
    fullName: '  Ramesh Kumar  ',
    email: ' ramesh@example.com ',
    phone: '+91 98765 43210',
    address: 'Sector 14, Gurugram',
  });
  assert.equal(savedLocal, true);
  assert.equal(useMunshiStore.getState().userProfile.fullName, 'Ramesh Kumar');
  assert.equal(useMunshiStore.getState().userProfile.email, 'ramesh@example.com');
});

test('Multi-page route helpers: resolveViewFromPathname and getEditorHref map Munshi routes cleanly', () => {
  assert.equal(resolveViewFromPathname('/'), 'home');
  assert.equal(resolveViewFromPathname('/editor'), 'editor');
  assert.equal(resolveViewFromPathname('/draft/case_123'), 'editor');
  assert.equal(resolveViewFromPathname('/documents'), 'documents');
  assert.equal(resolveViewFromPathname('/templates'), 'templates');
  assert.equal(resolveViewFromPathname('/profile'), 'profile');
  assert.equal(resolveViewFromPathname('/settings'), 'settings');
  assert.equal(resolveViewFromPathname('/unknown-path'), 'home');

  assert.equal(getEditorHref(null), ROUTES.editor);
  assert.equal(getEditorHref('case_abc-123'), '/draft/case_abc-123');
});

test('Multi-attachment queue: enforces 5-file / 30MB / 20-page caps, rejects duplicates, and uses OCR fingerprint cache', () => {
  clearOcrResultCache();

  const makeFakeFile = (name: string, size: number, lastModified = 1000): File =>
    ({ name, size, lastModified, type: name.endsWith('.pdf') ? 'application/pdf' : 'image/jpeg' }) as unknown as File;

  const bill1 = makeFakeFile('bill_1.pdf', 1024 * 1024, 100);
  const bill2 = makeFakeFile('bill_2.pdf', 1024 * 1024, 200);
  const cachedReceipt = makeFakeFile('receipt.jpg', 500 * 1024, 300);

  // Seed fingerprint cache for receipt.jpg (simulating earlier completed OCR)
  setCachedOcrResult(getFileFingerprint(cachedReceipt), {
    doc: { id: 'doc_cached', name: 'receipt.jpg', pages: 1, markdown: 'Paid ₹2,100' },
    contacts: [{ id: 'cnt_1', email: 'care@utility.gov.in', label: 'Utility', origin: 'document', trust: 'from_user_doc', snippet: 'care@utility.gov.in' }],
  });

  const batch1 = applyValidatedBatchAdditions({
    existing: [],
    candidates: [
      { file: bill1, valid: true, pages: 3, isPdf: true },
      { file: bill1, valid: true, pages: 3, isPdf: true }, // duplicate
      { file: bill2, valid: true, pages: 4, isPdf: true },
      { file: cachedReceipt, valid: true, pages: 1, isPdf: false },
    ],
  });

  assert.equal(batch1.addedCount, 3);
  assert.equal(batch1.nextItems[0].status, 'staged'); // deferred: not processed yet
  assert.equal(batch1.nextItems[2].status, 'ready'); // cache hit!
  assert.equal(batch1.nextItems[2].doc?.markdown, 'Paid ₹2,100');
  assert.ok(batch1.skippedMessages.some((m) => m.includes('already attached')));

  // Adding 4 more when 3 exist should accept 2 up to MAX_ATTACHMENTS_PER_CASE (5) and skip 2
  const extras = [4, 5, 6, 7].map((n) => ({
    file: makeFakeFile(`extra_${n}.jpg`, 100_000, n),
    valid: true,
    pages: 1,
    isPdf: false,
  }));
  const batch2 = applyValidatedBatchAdditions({
    existing: batch1.nextItems,
    candidates: extras,
  });
  assert.equal(batch2.addedCount, 2);
  assert.equal(batch2.nextItems.length, MAX_ATTACHMENTS_PER_CASE);

  const summary = computeBatchSummary(batch2.nextItems);
  assert.equal(summary.atCapacity, true);
  assert.equal(summary.totalPages, 10);

  // Page limit enforcement across batch (15 existing + 6 incoming > 20)
  const overPageBatch = applyValidatedBatchAdditions({
    existing: [],
    candidates: [{ file: makeFakeFile('dense.pdf', 1024, 999), valid: true, pages: 6, isPdf: true }],
    external: { count: 2, bytes: 2000, pages: MAX_TOTAL_PAGES_PER_CASE - 5 },
  });
  assert.equal(overPageBatch.addedCount, 0);
  assert.match(overPageBatch.skippedMessages[0], /20-page total limit/);

  // Batch byte cap enforcement
  const overSizeBatch = applyValidatedBatchAdditions({
    existing: [],
    candidates: [{ file: makeFakeFile('heavy.pdf', 5 * 1024 * 1024, 888), valid: true, pages: 2, isPdf: true }],
    external: { count: 2, bytes: MAX_TOTAL_BATCH_BYTES - 1024, pages: 2 },
  });
  assert.equal(overSizeBatch.addedCount, 0);
  assert.match(overSizeBatch.skippedMessages[0], /combined attachment limit/);

  clearOcrResultCache();
});

test('Zustand store: setCaseState syncs contacts and removeCaseDoc prunes doc-only evidence/facts while keeping speech facts', () => {
  const store = useMunshiStore.getState();
  store.resetNewCase();

  store.setCaseState({
    caseId: 'case_remove_doc',
    docType: 'billing_dispute',
    docTypeSource: 'user',
    params: {},
    inputLang: 'en-IN',
    segments: [{ id: 'seg_1', startMs: 0, endMs: 0, text: 'My meter was faulty', lang: 'en-IN' }],
    evidence: [
      { id: 'ev_sp_1', kind: 'speech', segmentId: 'seg_1', snippet: 'meter was faulty' },
      { id: 'ev_doc_1', kind: 'document', docId: 'doc_a', snippet: 'Bill #111' },
      { id: 'ev_doc_2', kind: 'document', docId: 'doc_b', snippet: 'Receipt #222' },
    ],
    docs: [
      { id: 'doc_a', name: 'bill.pdf', pages: 2, markdown: 'Bill #111' },
      { id: 'doc_b', name: 'receipt.jpg', pages: 1, markdown: 'Receipt #222' },
    ],
    facts: [
      { key: 'issue', label: 'Issue', value: 'Faulty meter', evidenceIds: ['ev_sp_1'], confidence: 1, status: 'extracted' },
      { key: 'billNo', label: 'Bill No', value: '111', evidenceIds: ['ev_doc_1'], confidence: 0.9, status: 'extracted' },
      { key: 'receiptNo', label: 'Receipt No', value: '222', evidenceIds: ['ev_doc_2'], confidence: 0.9, status: 'extracted' },
    ],
    contacts: [
      { id: 'cnt_doc_a_1', email: 'a@board.gov.in', label: 'Board', origin: 'document', trust: 'from_user_doc', snippet: 'a@board.gov.in' },
      { id: 'cnt_doc_b_1', email: 'b@bank.com', label: 'Bank', origin: 'document', trust: 'from_user_doc', snippet: 'b@bank.com' },
    ],
    round: 0,
  });

  // setCaseState syncs store.contacts automatically
  assert.equal(useMunshiStore.getState().contacts.length, 2);

  // Remove doc_a -> keeps speech fact, doc_b fact, and doc_b contact
  store.removeCaseDoc('doc_a');
  const next = useMunshiStore.getState();
  assert.equal(next.caseState?.docs.length, 1);
  assert.equal(next.caseState?.docs[0].id, 'doc_b');
  assert.equal(next.caseState?.facts.some((f) => f.key === 'billNo'), false);
  assert.equal(next.caseState?.facts.some((f) => f.key === 'issue'), true);
  assert.equal(next.caseState?.facts.some((f) => f.key === 'receiptNo'), true);
  assert.equal(next.contacts.length, 1);
  assert.equal(next.contacts[0].email, 'b@bank.com');
});

test('summarizeProcessedAttachments: reports allSucceeded cleanly and deduplicates contacts', () => {
  const dummyFile = new File([new Uint8Array(10)], 'photo.jpg', { type: 'image/jpeg' });
  const baseItem = (overrides: Partial<StagedAttachment>): StagedAttachment => ({
    id: 'att_1',
    fingerprint: 'photo.jpg::10::0',
    file: dummyFile,
    name: 'photo.jpg',
    size: 10,
    pages: 1,
    isPdf: false,
    status: 'ready',
    progress: 100,
    ...overrides,
  });

  const okSummary = summarizeProcessedAttachments(
    [
      baseItem({
        id: 'att_1',
        doc: { id: 'doc_1', name: 'photo.jpg', pages: 1, markdown: 'Bill text' },
        contacts: [
          {
            id: 'c1',
            email: 'care@utility.in',
            label: 'Care',
            origin: 'document',
            trust: 'from_user_doc',
            snippet: 'care@utility.in',
          },
        ],
      }),
      baseItem({
        id: 'att_2',
        name: 'receipt.jpg',
        doc: { id: 'doc_2', name: 'receipt.jpg', pages: 1, markdown: 'Receipt' },
        contacts: [
          {
            id: 'c2',
            email: 'care@utility.in',
            label: 'Care Duplicate',
            origin: 'document',
            trust: 'from_user_doc',
            snippet: 'care@utility.in',
          },
        ],
      }),
    ],
    false,
  );

  assert.equal(okSummary.allSucceeded, true);
  assert.equal(okSummary.aborted, false);
  assert.equal(okSummary.failedCount, 0);
  assert.equal(okSummary.docs.length, 2);
  assert.equal(okSummary.contacts.length, 1);

  const partialFail = summarizeProcessedAttachments(
    [
      baseItem({
        id: 'att_1',
        doc: { id: 'doc_1', name: 'photo.jpg', pages: 1, markdown: 'Bill text' },
      }),
      baseItem({
        id: 'att_2',
        status: 'failed',
        progress: 0,
        error: 'OCR error',
      }),
    ],
    false,
  );
  assert.equal(partialFail.allSucceeded, false);
  assert.equal(partialFail.failedCount, 1);
  assert.equal(partialFail.docs.length, 1);

  const abortedSummary = summarizeProcessedAttachments(
    [
      baseItem({
        id: 'att_1',
        doc: { id: 'doc_1', name: 'photo.jpg', pages: 1, markdown: 'Bill text' },
      }),
    ],
    true,
  );
  assert.equal(abortedSummary.allSucceeded, false);
  assert.equal(abortedSummary.aborted, true);
});

test('syncDraftToCloud recovers from stale/missing activeCaseId, skips non-UUID patches, coalesces creates, and stops on delete', async () => {
  const g = globalThis as {
    window?: unknown;
    localStorage?: unknown;
    sessionStorage?: unknown;
  };
  const prevWindow = g.window;
  const prevLocalStorage = g.localStorage;
  const prevSessionStorage = g.sessionStorage;
  const origUpdateCase = MunshiApiClient.updateCase;
  const origCreateCase = MunshiApiClient.createCase;
  const origDeleteCase = MunshiApiClient.deleteCase;

  const makeMemStorage = () => {
    const map = new Map<string, string>();
    return {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
    };
  };

  const staleUuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const freshUuid = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const nowIso = new Date().toISOString();

  const makeDraft = (caseId: string, text = 'Draft body content'): Draft => ({
    caseId,
    version: 1,
    lang: 'en-IN',
    docType: 'grievance',
    layout: 'letter',
    tone: { id: 'formal' },
    blocks: [{ id: 'b1', role: 'body', text, grounding: 'verified' }],
  });

  const makeDetail = (id: string, draft: Draft): CaseDetail => ({
    id,
    title: 'Test Grievance',
    isTitleCustom: false,
    docType: draft.docType,
    layout: draft.layout,
    lang: draft.lang,
    wordCount: 3,
    isPinned: false,
    createdAt: nowIso,
    updatedAt: nowIso,
    draft: { ...draft, caseId: id },
    caseState: null,
  });

  try {
    g.window = {};
    g.localStorage = makeMemStorage();
    g.sessionStorage = makeMemStorage();
    useMunshiStore.getState().resetNewCase();

    // 1. Stale UUID returning 404 'Case not found.' recovers cleanly via createCase
    let updateCalls = 0;
    let createCalls = 0;
    MunshiApiClient.updateCase = async () => {
      updateCalls++;
      throw {
        code: 'VALIDATION_FAILED',
        message: 'Case not found.',
        requestId: 'req_404',
        retryable: false,
      };
    };
    MunshiApiClient.createCase = async (input) => {
      createCalls++;
      return makeDetail(freshUuid, input.draft);
    };
    MunshiApiClient.deleteCase = async () => ({ ok: true });

    const draft1 = makeDraft(staleUuid);
    useMunshiStore.setState({
      authStatus: 'authenticated',
      activeCaseId: staleUuid,
      draft: draft1,
      caseState: null,
      savedCases: [
        {
          id: staleUuid,
          title: 'Stale',
          isTitleCustom: false,
          docType: 'grievance',
          layout: 'letter',
          lang: 'en-IN',
          wordCount: 3,
          isPinned: false,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ],
    });

    await useMunshiStore.getState().syncDraftToCloud();
    const afterRecover = useMunshiStore.getState();
    assert.equal(updateCalls, 1);
    assert.equal(createCalls, 1);
    assert.equal(afterRecover.activeCaseId, freshUuid);
    assert.equal(afterRecover.draft?.caseId, freshUuid);
    assert.equal(afterRecover.savedCases.some((c) => c.id === staleUuid), false);
    assert.equal(afterRecover.savedCases.some((c) => c.id === freshUuid), true);

    // 2. Local non-UUID saved doc opened while authenticated does not keep bogus activeCaseId or hit updateCase
    useMunshiStore.getState().openSavedDraft({
      id: 'case_local_only_123',
      title: 'Local Draft',
      docType: 'grievance',
      layout: 'letter',
      lang: 'en-IN',
      updatedAt: nowIso,
      createdAt: nowIso,
      wordCount: 3,
      draft: makeDraft('case_local_only_123'),
      caseState: null,
    });
    assert.equal(useMunshiStore.getState().activeCaseId, null);

    // 3. Concurrent syncDraftToCloud calls with activeCaseId === null serialize so createCase runs once
    updateCalls = 0;
    createCalls = 0;
    const secondUuid = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    MunshiApiClient.createCase = async (input) => {
      createCalls++;
      await new Promise((r) => setTimeout(r, 20));
      return makeDetail(secondUuid, input.draft);
    };
    MunshiApiClient.updateCase = async (id, input) => {
      updateCalls++;
      return makeDetail(id, input.draft || makeDraft(id));
    };

    await Promise.all([
      useMunshiStore.getState().syncDraftToCloud(),
      useMunshiStore.getState().syncDraftToCloud(),
    ]);
    assert.equal(createCalls, 1);
    assert.equal(updateCalls, 1);
    assert.equal(useMunshiStore.getState().activeCaseId, secondUuid);

    // 4. Deleting an active draft while updateCase returns 404 neither logs nor recreates via createCase
    createCalls = 0;
    let releaseUpdate!: () => void;
    const updatePending = new Promise<void>((r) => {
      releaseUpdate = r;
    });
    MunshiApiClient.updateCase = async () => {
      await updatePending;
      throw {
        code: 'VALIDATION_FAILED',
        message: 'Case not found.',
        requestId: 'req_deleted',
        retryable: false,
      };
    };

    const syncPromise = useMunshiStore.getState().syncDraftToCloud();
    useMunshiStore.getState().deleteSavedDraft(secondUuid);
    releaseUpdate();
    await syncPromise;
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(createCalls, 0);
    assert.equal(useMunshiStore.getState().activeCaseId, null);
  } finally {
    MunshiApiClient.updateCase = origUpdateCase;
    MunshiApiClient.createCase = origCreateCase;
    MunshiApiClient.deleteCase = origDeleteCase;
    useMunshiStore.getState().resetNewCase();
    useMunshiStore.setState({ authStatus: 'unauthenticated', savedCases: [] });
    if (prevWindow === undefined) delete g.window;
    else g.window = prevWindow;
    if (prevLocalStorage === undefined) delete g.localStorage;
    else g.localStorage = prevLocalStorage;
    if (prevSessionStorage === undefined) delete g.sessionStorage;
    else g.sessionStorage = prevSessionStorage;
  }
});

test('Zustand store: fontSizeOffset defaults to 1, updates via setFontSizeOffset, and persists across rehydrate', () => {
  const g = globalThis as {
    window?: unknown;
    localStorage?: unknown;
    sessionStorage?: unknown;
  };
  const prevWindow = g.window;
  const prevLocalStorage = g.localStorage;
  const prevSessionStorage = g.sessionStorage;

  const makeMemStorage = () => {
    const map = new Map<string, string>();
    return {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
    };
  };

  try {
    const ls = makeMemStorage();
    const ss = makeMemStorage();
    g.window = { innerWidth: 1024 };
    g.localStorage = ls;
    g.sessionStorage = ss;

    assert.equal(useMunshiStore.getState().fontSizeOffset, 1);

    useMunshiStore.getState().setFontSizeOffset(3);
    assert.equal(useMunshiStore.getState().fontSizeOffset, 3);
    assert.equal(ls.getItem('munshi_font_size_v4.0.0'), '3');

    // Reset in-memory value and rehydrate from storage
    useMunshiStore.setState({ fontSizeOffset: 1 });
    useMunshiStore.getState().rehydrate();
    assert.equal(useMunshiStore.getState().fontSizeOffset, 3);
  } finally {
    useMunshiStore.setState({ fontSizeOffset: 1 });
    if (prevWindow === undefined) delete g.window;
    else g.window = prevWindow;
    if (prevLocalStorage === undefined) delete g.localStorage;
    else g.localStorage = prevLocalStorage;
    if (prevSessionStorage === undefined) delete g.sessionStorage;
    else g.sessionStorage = prevSessionStorage;
  }
});

test('extractEmailComposition & PDF filename: optimizes email body and builds .pdf filename', async () => {
  const { extractEmailComposition, buildSafeDownloadFilename } = await import(
    '../src/lib/document-blocks.ts'
  );

  const sampleDraft = {
    caseId: 'case_email_opt',
    version: 1,
    lang: 'en-IN',
    docType: 'grievance',
    layout: 'letter' as const,
    tone: { id: 'formal' },
    blocks: [
      { id: 'b1', role: 'sender' as const, text: 'Aarav Sharma\n12 MG Road', evidenceIds: [], grounding: 'verified' as const },
      { id: 'b2', role: 'date' as const, text: '29 Nov 2026', evidenceIds: [], grounding: 'verified' as const },
      { id: 'b3', role: 'recipient' as const, text: 'To,\nThe Grievance Officer', evidenceIds: [], grounding: 'verified' as const },
      { id: 'b4', role: 'subject' as const, text: 'Subject: Billing discrepancy in account 4421', evidenceIds: [], grounding: 'verified' as const },
      { id: 'b5', role: 'salutation' as const, text: 'Respected Sir/Madam,', evidenceIds: [], grounding: 'verified' as const },
      { id: 'b6', role: 'body' as const, text: 'I am writing to report an incorrect charge on my latest bill.', evidenceIds: [], grounding: 'verified' as const },
      { id: 'b7', role: 'closing' as const, text: 'Sincerely,\nAarav Sharma', evidenceIds: [], grounding: 'verified' as const },
      { id: 'b8', role: 'enclosures' as const, text: 'Enclosures: bill.pdf', evidenceIds: [], grounding: 'verified' as const },
      { id: 'b9', role: 'disclaimer' as const, text: 'AI-assisted draft.', evidenceIds: [], grounding: 'verified' as const },
    ],
  };

  const { subject, body } = extractEmailComposition(sampleDraft, 'Grievance');
  assert.equal(subject, 'Billing discrepancy in account 4421');
  assert.ok(!body.includes('12 MG Road'), 'Must exclude sender address from email body');
  assert.ok(!body.includes('29 Nov 2026'), 'Must exclude letter date from email body');
  assert.ok(!body.includes('The Grievance Officer'), 'Must exclude postal recipient block');
  assert.ok(!body.includes('Enclosures:'), 'Must exclude enclosures block');
  assert.ok(!body.includes('AI-assisted draft'), 'Must exclude disclaimer block');
  assert.equal(
    body,
    'Respected Sir/Madam,\n\nI am writing to report an incorrect charge on my latest bill.\n\nSincerely,\nAarav Sharma',
  );

  const pdfFilename = buildSafeDownloadFilename(sampleDraft, 'Munshi_Document', '', 'pdf');
  assert.ok(pdfFilename.endsWith('.pdf'), 'Download filename must end with .pdf');
  assert.ok(!pdfFilename.endsWith('.txt'), 'Download filename must not end with .txt');
});

test('Auto-sync: updateDraftBlock and undoDraft automatically persist changes after debounce', async () => {
  const g = globalThis as {
    window?: unknown;
    localStorage?: unknown;
    sessionStorage?: unknown;
  };
  const prevWindow = g.window;
  const prevLocalStorage = g.localStorage;
  const prevSessionStorage = g.sessionStorage;

  const makeMemStorage = () => {
    const map = new Map<string, string>();
    return {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
    };
  };

  try {
    g.window = { innerWidth: 1024 };
    g.localStorage = makeMemStorage();
    g.sessionStorage = makeMemStorage();

    useMunshiStore.getState().resetNewCase();
    useMunshiStore.setState({ authStatus: 'unauthenticated', lastSavedAt: null });

    const initialDraft = {
      caseId: 'case_autosync_test',
      version: 1,
      lang: 'en-IN',
      docType: 'grievance',
      layout: 'letter' as const,
      tone: { id: 'formal' },
      blocks: [
        { id: 'b1', role: 'body' as const, text: 'Initial text', evidenceIds: [], grounding: 'verified' as const },
      ],
    };

    useMunshiStore.getState().setDraft(initialDraft, true);
    useMunshiStore.setState({ lastSavedAt: null });

    // Small edit via updateDraftBlock should auto-save after debounce (~600ms)
    useMunshiStore.getState().updateDraftBlock('b1', 'Small edit');
    await new Promise((r) => setTimeout(r, 700));

    assert.ok(
      useMunshiStore.getState().lastSavedAt instanceof Date,
      'updateDraftBlock must automatically trigger saveCurrentDraft after debounce',
    );
    assert.equal(useMunshiStore.getState().draft?.blocks[0].text, 'Small edit');
  } finally {
    useMunshiStore.getState().resetNewCase();
    if (prevWindow === undefined) delete g.window;
    else g.window = prevWindow;
    if (prevLocalStorage === undefined) delete g.localStorage;
    else g.localStorage = prevLocalStorage;
    if (prevSessionStorage === undefined) delete g.sessionStorage;
    else g.sessionStorage = prevSessionStorage;
  }
});

test('Multi-profile helpers & Zustand store: create, edit, select, persist, and delete profiles for someone else', async () => {
  const {
    SELF_PROFILE_ID,
    CUSTOM_PROFILE_ID,
    resolveActiveSenderProfile,
    getActiveSenderContext,
    formatSenderProfileBlock,
    matchesAnyFormattedProfile,
  } = await import('../src/lib/profiles.ts');

  const g = globalThis as unknown as Record<string, unknown>;
  const prevWindow = g.window;
  const prevLocalStorage = g.localStorage;
  const prevSessionStorage = g.sessionStorage;

  const makeMemStorage = () => {
    const map = new Map<string, string>();
    return {
      getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
    };
  };

  g.window = { innerWidth: 1024 };
  g.localStorage = makeMemStorage();
  g.sessionStorage = makeMemStorage();

  try {
    const store = useMunshiStore.getState();
    await store.signOutUser();

    await store.saveUserProfile({
      fullName: 'Aarav Sharma',
      email: 'aarav@example.com',
      phone: '+91 9876543210',
      address: '12 MG Road',
      designation: 'Citizen',
      organization: '',
    });

    // Create two profiles for someone else
    const p1 = await useMunshiStore.getState().saveOtherProfile({
      fullName: 'Meera Nair',
      email: 'meera@example.com',
      phone: '+91 9988776655',
      address: '45 Park Street',
      designation: 'Manager',
      organization: 'Acme Corp',
    });
    assert.ok(p1 && p1.id, 'First other profile should be created with an id');

    const p2 = await useMunshiStore.getState().saveOtherProfile({
      fullName: 'Rohan Das',
      email: '',
      phone: '',
      address: '88 Lake Road',
      designation: '',
      organization: '',
    });
    assert.ok(p2 && p2.id && p2.id !== p1.id, 'Second other profile should have a distinct id');
    assert.equal(useMunshiStore.getState().otherProfiles.length, 2);

    // Edit first profile
    const editedP1 = await useMunshiStore.getState().saveOtherProfile(
      {
        fullName: 'Meera Nair-Kapoor',
        email: 'meera@example.com',
        phone: '+91 9988776655',
        address: '45 Park Street',
        designation: 'Director',
        organization: 'Acme Corp',
      },
      p1.id,
    );
    assert.ok(editedP1);
    assert.equal(editedP1.id, p1.id);
    assert.equal(useMunshiStore.getState().otherProfiles.length, 2);
    assert.equal(useMunshiStore.getState().otherProfiles[0].fullName, 'Meera Nair-Kapoor');

    // Select edited profile as active
    useMunshiStore.getState().setActiveProfileId(p1.id);
    assert.equal(useMunshiStore.getState().activeProfileId, p1.id);

    // Reset in-memory state and rehydrate from localStorage
    useMunshiStore.setState({ otherProfiles: [], activeProfileId: SELF_PROFILE_ID });
    useMunshiStore.getState().rehydrate();
    assert.equal(useMunshiStore.getState().otherProfiles.length, 2);
    assert.equal(useMunshiStore.getState().activeProfileId, p1.id);

    const stateAfter = useMunshiStore.getState();
    const resolved = resolveActiveSenderProfile(
      stateAfter.userProfile,
      stateAfter.otherProfiles,
      stateAfter.activeProfileId,
    );
    assert.equal(resolved.mode, 'other');
    assert.equal(resolved.displayName, 'Meera Nair-Kapoor');

    const ctx = getActiveSenderContext(
      stateAfter.userProfile,
      stateAfter.otherProfiles,
      stateAfter.activeProfileId,
    );
    assert.equal(ctx.draftingForSelf, true);
    assert.equal(ctx.senderProfile?.fullName, 'Meera Nair-Kapoor');

    const formatted = formatSenderProfileBlock(editedP1);
    assert.ok(formatted.includes('Meera Nair-Kapoor'));
    assert.ok(formatted.includes('Director'));
    assert.equal(matchesAnyFormattedProfile(formatted, stateAfter.userProfile, stateAfter.otherProfiles), true);

    // Custom mode omits senderProfile
    const customCtx = getActiveSenderContext(
      stateAfter.userProfile,
      stateAfter.otherProfiles,
      CUSTOM_PROFILE_ID,
    );
    assert.equal(customCtx.draftingForSelf, false);
    assert.equal(customCtx.senderProfile, undefined);

    // Deleting the active other profile resets activeProfileId to SELF_PROFILE_ID
    const deleted = await useMunshiStore.getState().deleteOtherProfile(p1.id);
    assert.equal(deleted, true);
    assert.equal(useMunshiStore.getState().otherProfiles.length, 1);
    assert.equal(useMunshiStore.getState().activeProfileId, SELF_PROFILE_ID);
  } finally {
    if (prevWindow === undefined) delete g.window;
    else g.window = prevWindow;
    if (prevLocalStorage === undefined) delete g.localStorage;
    else g.localStorage = prevLocalStorage;
    if (prevSessionStorage === undefined) delete g.sessionStorage;
    else g.sessionStorage = prevSessionStorage;
  }
});

test('Credits & BYOK: routes resolve /credits and store persists & clears BYOK config', () => {
  assert.equal(ROUTES.credits, '/credits');
  assert.equal(resolveViewFromPathname('/credits'), 'credits');

  const g = globalThis as Record<string, unknown>;
  const prevWindow = g.window;
  const prevLocalStorage = g.localStorage;
  const prevSessionStorage = g.sessionStorage;
  const storeMap = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => storeMap.get(k) ?? null,
    setItem: (k: string, v: string) => { storeMap.set(k, v); },
    removeItem: (k: string) => { storeMap.delete(k); },
    clear: () => { storeMap.clear(); },
  };
  g.window = { localStorage: mockStorage, sessionStorage: mockStorage };
  g.localStorage = mockStorage;
  g.sessionStorage = mockStorage;

  try {
    useMunshiStore.getState().setByokConfig({
      enabled: true,
      provider: 'gemini',
      apiKey: 'AIzaTestKey123',
      model: 'gemini-2.5-flash',
    });

    useMunshiStore.getState().rehydrate();
    const rehydrated = useMunshiStore.getState().byokConfig;
    assert.equal(rehydrated.enabled, true);
    assert.equal(rehydrated.provider, 'gemini');
    assert.equal(rehydrated.apiKey, 'AIzaTestKey123');

    useMunshiStore.getState().clearByokConfig();
    const cleared = useMunshiStore.getState().byokConfig;
    assert.equal(cleared.enabled, false);
    assert.equal(cleared.apiKey, '');
  } finally {
    if (prevWindow === undefined) delete g.window;
    else g.window = prevWindow;
    if (prevLocalStorage === undefined) delete g.localStorage;
    else g.localStorage = prevLocalStorage;
    if (prevSessionStorage === undefined) delete g.sessionStorage;
    else g.sessionStorage = prevSessionStorage;
  }
});






