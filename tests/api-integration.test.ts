/**
 * API route integration tests (middleware, validation, streaming, and error envelopes).
 * Run with: node --loader ./scripts/loader.mjs --experimental-strip-types tests/api-integration.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.ACCESS_CODE = 'test-secret-code';
process.env.SARVAM_API_KEY = 'sk_test_mock_sarvam_key';
process.env.SEARCH_API_KEY = 'test_search_key';

import { GET as healthGet } from '../src/app/api/health/route.ts';
import { POST as understandPost } from '../src/app/api/understand/route.ts';
import { POST as draftPost } from '../src/app/api/draft/route.ts';
import { POST as commandPost } from '../src/app/api/command/route.ts';
import { POST as translatePost } from '../src/app/api/translate/route.ts';
import { POST as ttsPost } from '../src/app/api/tts/route.ts';
import { GET as visionStatusGet } from '../src/app/api/vision/status/route.ts';
import { POST as visionPost } from '../src/app/api/vision/route.ts';
import { POST as sttPost } from '../src/app/api/stt/route.ts';
import { GET as casesGet, POST as casesPost } from '../src/app/api/cases/route.ts';
import {
  GET as caseDetailGet,
  PATCH as caseDetailPatch,
  DELETE as caseDetailDelete,
} from '../src/app/api/cases/[caseId]/route.ts';
import { GET as profileGet, PATCH as profilePatch } from '../src/app/api/me/profile/route.ts';
import { setSessionResolverForTesting } from '../src/server/middleware.ts';
import { setCasesRepoForTesting, type CasesRepository } from '../src/server/db/cases.ts';
import { setProfileRepoForTesting, type ProfileRepository } from '../src/server/db/profile.ts';
import type { CaseDetail, CaseSummary, ProfileSync } from '../src/contracts/index.ts';
import { checkRateLimit, checkDailyLimit } from '../src/server/rate-limit.ts';
import { estimateTokens } from '../src/server/text-budget.ts';
import { planWebSearch } from '../src/server/search/planner.ts';

// Default test session resolver reads x-test-user-id (falls back to user_test_default unless x-unauthenticated=1)
setSessionResolverForTesting(async (req) => {
  if (req.headers.get('x-unauthenticated') === '1') return null;
  const userId = req.headers.get('x-test-user-id') || 'user_test_default';
  return { userId, userEmail: `${userId}@example.com` };
});

function createRequest(
  url: string,
  method = 'POST',
  body?: unknown,
  headers?: Record<string, string>,
): Request {
  const h = new Headers(headers || {});
  if (body && !h.has('content-type')) {
    h.set('content-type', 'application/json');
  }
  return new Request(url, {
    method,
    headers: h,
    body: body ? JSON.stringify(body) : undefined,
  });
}

async function withMockFetch(
  handler: (url: string, init?: RequestInit) => Promise<Response>,
  fn: () => Promise<void>,
): Promise<void> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    return handler(url, init);
  }) as typeof fetch;

  try {
    await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// ── 1. Health Route ──────────────────────────────────────────────────────────

test('GET /api/health succeeds without access code', async () => {
  const res = await healthGet();
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.service, 'munshi-backend');
});

// ── 2. Session Auth Protection & Cross-User Isolation ────────────────────────

test('Protected routes reject unauthenticated requests with 403 ACCESS_DENIED', async () => {
  const unauthHeaders = { 'x-unauthenticated': '1' };

  const understandRes = await understandPost(
    createRequest('http://localhost:3000/api/understand', 'POST', { docTypeId: 'grievance', segments: [], docs: [], inputLang: 'hi-IN' }, unauthHeaders),
  );
  assert.equal(understandRes.status, 403);
  assert.equal((await understandRes.json()).code, 'ACCESS_DENIED');

  const casesRes = await casesGet(createRequest('http://localhost:3000/api/cases', 'GET', undefined, unauthHeaders));
  assert.equal(casesRes.status, 403);
  assert.equal((await casesRes.json()).code, 'ACCESS_DENIED');

  const profileRes = await profileGet(createRequest('http://localhost:3000/api/me/profile', 'GET', undefined, unauthHeaders));
  assert.equal(profileRes.status, 403);
  assert.equal((await profileRes.json()).code, 'ACCESS_DENIED');

  const visionRes = await visionStatusGet(new Request('http://localhost:3000/api/vision/status?jobId=j1', { headers: unauthHeaders }));
  assert.equal(visionRes.status, 403);
  assert.equal((await visionRes.json()).code, 'ACCESS_DENIED');
});

test('Authenticated requests succeed on protected AI routes', async () => {
  await withMockFetch(
    async () =>
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                detectedDocTypeId: 'grievance',
                docTypeConfidence: 0.92,
                extractedFacts: [],
                missingFacts: [],
              }),
            },
          },
        ],
      }),
    async () => {
      const req = createRequest('http://localhost:3000/api/understand', 'POST', {
        docTypeId: 'grievance',
        segments: [],
        docs: [],
        inputLang: 'hi-IN',
      });

      const res = await understandPost(req);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.docType, 'grievance');
    },
  );
});

test('Cross-user isolation: User B cannot read, rename, update, or delete User A cases', async () => {
  const store = new Map<string, { userId: string; detail: CaseDetail }>();
  const mockRepo: CasesRepository = {
    async listCases(userId, query) {
      const items: CaseSummary[] = [];
      for (const entry of store.values()) {
        if (entry.userId !== userId) continue;
        if (query && !entry.detail.title.toLowerCase().includes(query.toLowerCase())) continue;
        const { draft: _d, caseState: _cs, ...summary } = entry.detail;
        items.push(summary);
      }
      return items;
    },
    async getCaseById(userId, caseId) {
      const entry = store.get(caseId);
      return entry && entry.userId === userId ? entry.detail : null;
    },
    async createCase(userId, input) {
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const detail: CaseDetail = {
        id,
        title: input.title || 'Untitled',
        isTitleCustom: Boolean(input.title),
        docType: input.draft.docType,
        layout: input.draft.layout,
        lang: input.draft.lang,
        wordCount: 5,
        isPinned: Boolean(input.isPinned),
        createdAt: now,
        updatedAt: now,
        draft: { ...input.draft, caseId: id },
        caseState: input.caseState ?? null,
      };
      store.set(id, { userId, detail });
      return detail;
    },
    async updateCase(userId, caseId, input) {
      const entry = store.get(caseId);
      if (!entry || entry.userId !== userId) return null;
      const next: CaseDetail = {
        ...entry.detail,
        title: input.title ? input.title : entry.detail.title,
        isTitleCustom: input.title ? true : entry.detail.isTitleCustom,
        isPinned: input.isPinned ?? entry.detail.isPinned,
        draft: input.draft ? { ...input.draft, caseId } : entry.detail.draft,
        updatedAt: new Date().toISOString(),
      };
      store.set(caseId, { userId, detail: next });
      return next;
    },
    async deleteCase(userId, caseId) {
      const entry = store.get(caseId);
      if (!entry || entry.userId !== userId) return false;
      store.delete(caseId);
      return true;
    },
  };

  setCasesRepoForTesting(mockRepo);
  try {
    const userA = { 'x-test-user-id': 'user_A' };
    const userB = { 'x-test-user-id': 'user_B' };

    // User A creates a private case
    const createRes = await casesPost(
      createRequest(
        'http://localhost:3000/api/cases',
        'POST',
        {
          title: 'Private RTI Filing',
          draft: {
            caseId: 'temp',
            version: 1,
            lang: 'en-IN',
            docType: 'rti',
            layout: 'letter',
            tone: { id: 'formal' },
            blocks: [{ id: 'b1', role: 'body', text: 'Confidential fact', evidenceIds: [], grounding: 'verified' }],
          },
        },
        userA,
      ),
    );
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as CaseDetail;

    // User B lists cases -> empty
    const listBRes = await casesGet(createRequest('http://localhost:3000/api/cases', 'GET', undefined, userB));
    assert.equal(listBRes.status, 200);
    assert.equal((await listBRes.json()).cases.length, 0);

    // User B tries GET / PATCH / DELETE on User A's case -> 404
    const getB = await caseDetailGet(createRequest(`http://localhost:3000/api/cases/${created.id}`, 'GET', undefined, userB));
    assert.equal(getB.status, 404);

    const patchB = await caseDetailPatch(
      createRequest(`http://localhost:3000/api/cases/${created.id}`, 'PATCH', { title: 'Hacked' }, userB),
    );
    assert.equal(patchB.status, 404);

    const delB = await caseDetailDelete(createRequest(`http://localhost:3000/api/cases/${created.id}`, 'DELETE', undefined, userB));
    assert.equal(delB.status, 404);

    // User A still owns untouched case
    const getA = await caseDetailGet(createRequest(`http://localhost:3000/api/cases/${created.id}`, 'GET', undefined, userA));
    assert.equal(getA.status, 200);
    assert.equal((await getA.json()).title, 'Private RTI Filing');
  } finally {
    setCasesRepoForTesting(null);
  }
});

test('Protected routes propagate x-request-id in error envelopes', async () => {
  const customReqId = 'req_custom_trace_987';
  const req = createRequest(
    'http://localhost:3000/api/command',
    'POST',
    {},
    {
      'x-access-code': 'test-secret-code',
      'x-request-id': customReqId,
    },
  );

  const res = await commandPost(req);
  assert.equal(res.status, 400);
  const data = await res.json();
  assert.equal(data.requestId, customReqId);
  assert.equal(data.code, 'VALIDATION_FAILED');
});

// ── 3. Request Body Validation ───────────────────────────────────────────────

test('Validation: rejects malformed bodies with 400 VALIDATION_FAILED', async () => {
  const req = createRequest(
    'http://localhost:3000/api/understand',
    'POST',
    { docTypeId: 123 },
    { 'x-access-code': 'test-secret-code' },
  );

  const res = await understandPost(req);
  assert.equal(res.status, 400);
  const data = await res.json();
  assert.equal(data.code, 'VALIDATION_FAILED');
});

test('Validation: GET /api/vision/status requires jobId parameter', async () => {
  const req = new Request('http://localhost:3000/api/vision/status', {
    headers: { 'x-access-code': 'test-secret-code' },
  });

  const res = await visionStatusGet(req);
  assert.equal(res.status, 400);
  const data = await res.json();
  assert.equal(data.code, 'VALIDATION_FAILED');
  assert.match(data.message, /Missing 'jobId'/);
});

// ── 4. Rate Limiter In-Memory Store ─────────────────────────────────────────

test('Rate limiter increments and blocks after limits are exceeded', async () => {
  const testIp = '192.0.2.99';

  let allowed = true;
  for (let i = 0; i < 35; i++) {
    allowed = await checkRateLimit(testIp);
    if (!allowed) break;
  }
  assert.equal(allowed, false);
});

test('Daily resource limits enforce caps on vision, stt, and lookups', async () => {
  const testIp = '198.51.100.42';

  for (let i = 0; i < 20; i++) {
    const ok = await checkDailyLimit(testIp, 'lookups', 1);
    assert.equal(ok, true);
  }

  const blocked = await checkDailyLimit(testIp, 'lookups', 1);
  assert.equal(blocked, false);
});

// ── 5. Speech-to-Text Route ──────────────────────────────────────────────────

test('POST /api/stt returns empty segments on micro-click recordings without error', async () => {
  const formData = new FormData();
  formData.append('audio', new Blob(['short'], { type: 'audio/webm' }), 'audio.webm');
  formData.append('lang', 'auto');

  const req = new Request('http://localhost:3000/api/stt', {
    method: 'POST',
    headers: { 'x-access-code': 'test-secret-code' },
    body: formData,
  });

  const res = await sttPost(req);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.deepEqual(data, { segments: [] });
});

test('POST /api/stt rejects missing audio field with 400 VALIDATION_FAILED', async () => {
  const formData = new FormData();
  formData.append('lang', 'hi-IN');

  const req = new Request('http://localhost:3000/api/stt', {
    method: 'POST',
    headers: { 'x-access-code': 'test-secret-code' },
    body: formData,
  });

  const res = await sttPost(req);
  assert.equal(res.status, 400);
  const data = await res.json();
  assert.equal(data.code, 'VALIDATION_FAILED');
});

// ── 6. Draft, Translate & TTS Routes (Mocked Upstream) ───────────────────────

test('POST /api/draft streams NDJSON frames and appends locked disclaimer for RTI', async () => {
  await withMockFetch(
    async () =>
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                blocks: [
                  { role: 'subject', text: 'RTI Request for Road Repair', evidenceSnippet: 'road repair' },
                  { role: 'body', text: 'Please share expenditure details for road repair.', evidenceSnippet: 'road repair' },
                ],
              }),
            },
          },
        ],
      }),
    async () => {
      const req = createRequest('http://localhost:3000/api/draft', 'POST', {
        case: {
          caseId: 'case_rti_1',
          docType: 'rti',
          docTypeSource: 'user',
          params: {},
          inputLang: 'en-IN',
          segments: [{ id: 's1', startMs: 0, endMs: 1000, text: 'road repair details', lang: 'en-IN' }],
          evidence: [{ id: 'ev_1', kind: 'speech', segmentId: 's1', snippet: 'road repair' }],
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

      const res = await draftPost(req);
      assert.equal(res.status, 200);
      const raw = await res.text();
      const frames = raw
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));

      const doneFrame = frames.find((f) => f.type === 'done');
      assert.ok(doneFrame, 'Expected done event in NDJSON stream');
      const disclaimer = doneFrame.draft.blocks.find((b: { role: string }) => b.role === 'disclaimer');
      assert.ok(disclaimer, 'RTI draft must carry disclaimer block');
      assert.equal(disclaimer.locked, true);
    },
  );
});

test('POST /api/draft preserves AppError codes in NDJSON error frames', async () => {
  await withMockFetch(
    async () =>
      new Response(JSON.stringify({ message: 'Bad upstream payload' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }),
    async () => {
      const req = createRequest(
        'http://localhost:3000/api/draft',
        'POST',
        {
          case: {
            caseId: 'case_err_1',
            docType: 'general_letter',
            docTypeSource: 'user',
            params: {},
            inputLang: 'en-IN',
            segments: [],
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
        },
        { 'x-request-id': 'req_stream_err' },
      );

      const res = await draftPost(req);
      const frames = (await res.text())
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      const errFrame = frames.find((f) => f.type === 'error');
      assert.ok(errFrame);
      assert.equal(errFrame.error.code, 'UPSTREAM_ERROR');
      assert.equal(errFrame.error.requestId, 'req_stream_err');
    },
  );
});

test('POST /api/translate translates blocks and preserves identifiers', async () => {
  await withMockFetch(
    async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}'));
      return Response.json({
        translated_text: `Translated(${body.input})`,
      });
    },
    async () => {
      const req = createRequest('http://localhost:3000/api/translate', 'POST', {
        draft: {
          caseId: 'case_tr_1',
          version: 1,
          lang: 'en-IN',
          docType: 'grievance',
          layout: 'letter',
          tone: { id: 'formal' },
          blocks: [
            {
              id: 'b1',
              role: 'body',
              text: 'Account 123456 is overbilled.',
              evidenceIds: ['ev_1'],
              grounding: 'verified',
            },
          ],
        },
        targetLang: 'hi-IN',
      });

      const res = await translatePost(req);
      assert.equal(res.status, 200);
      const translated = await res.json();
      assert.equal(translated.lang, 'hi-IN');
      assert.equal(translated.version, 2);
      assert.equal(translated.blocks[0].grounding, 'verified');
    },
  );
});

test('POST /api/tts validates supported languages and returns audio chunks', async () => {
  const invalidReq = createRequest('http://localhost:3000/api/tts', 'POST', {
    text: 'Hello',
    lang: 'xx-YY',
  });
  const invalidRes = await ttsPost(invalidReq);
  assert.equal(invalidRes.status, 400);
  const invalidData = await invalidRes.json();
  assert.equal(invalidData.code, 'UNSUPPORTED_LANGUAGE');

  await withMockFetch(
    async () => Response.json({ audios: ['UklGRg=='] }),
    async () => {
      const validReq = createRequest('http://localhost:3000/api/tts', 'POST', {
        text: 'Namaste',
        lang: 'hi-IN',
      });
      const validRes = await ttsPost(validReq);
      assert.equal(validRes.status, 200);
      const validData = await validRes.json();
      assert.deepEqual(validData.audios, ['UklGRg==']);
    },
  );
});

// ── 7. Context Budget & Search Planner Regression Tests ──────────────────────

test('POST /api/understand bounds oversized OCR base64/text payload within 32K context window', async () => {
  const hugeBase64Doc = [
    'Receipt #HS-901 Amount ₹4,500 paid on 2026-11-20.',
    `![payment](data:image/jpeg;base64,${'C'.repeat(200_000)})`,
    'Details '.repeat(12_000),
    'Transaction ID: TXN998877',
  ].join('\n');

  let observedPromptTokens = 0;
  let callCount = 0;

  await withMockFetch(
    async (_url, init) => {
      callCount++;
      const body = JSON.parse(String(init?.body || '{}')) as {
        messages?: Array<{ content: string }>;
        max_tokens?: number;
      };

      // First call is planWebSearch
      if (callCount === 1) {
        return Response.json({
          choices: [{ message: { content: JSON.stringify({ needsSearch: false, queries: [] }) } }],
        });
      }

      const totalMsgTokens = (body.messages || []).reduce(
        (sum, m) => sum + estimateTokens(m.content),
        0,
      );
      observedPromptTokens = totalMsgTokens;
      assert.ok(
        totalMsgTokens + (body.max_tokens || 2048) <= 32_000,
        `Prompt (${totalMsgTokens}) + max_tokens exceeded 32K window`,
      );

      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                detectedDocTypeId: 'billing_dispute',
                docTypeConfidence: 0.96,
                extractedFacts: [
                  {
                    key: 'amount',
                    label: 'Amount',
                    value: '₹4,500',
                    evidenceSnippet: '₹4,500',
                    confidence: 0.95,
                    status: 'extracted',
                  },
                ],
                missingFacts: [],
              }),
            },
          },
        ],
      });
    },
    async () => {
      const promptText = 'Hair Smart India-ને payment proof વિશે email લખો.';
      const req = createRequest('http://localhost:3000/api/understand', 'POST', {
        docTypeId: 'billing_dispute',
        customBrief: promptText,
        segments: [{ id: 'seg_1', startMs: 0, endMs: 0, text: promptText, lang: 'gu-IN' }],
        docs: [{ id: 'doc_1', name: 'unnamed (1).jpg', pages: 1, markdown: hugeBase64Doc }],
        inputLang: 'gu-IN',
      });

      const res = await understandPost(req);
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.docType, 'billing_dispute');
      assert.ok(observedPromptTokens > 0 && observedPromptTokens < 30_000);
      assert.equal(data.docs[0].markdown.includes('CCCC'), false);
    },
  );
});

test('planWebSearch skips creative doc types and respects explicit needsSearch=false', async () => {
  let fetchCalled = false;
  await withMockFetch(
    async () => {
      fetchCalled = true;
      return Response.json({
        choices: [{ message: { content: JSON.stringify({ needsSearch: false, queries: [] }) } }],
      });
    },
    async () => {
      const creativePlan = await planWebSearch('Write a monsoon poem about rain', {
        docTypeId: 'poem',
      });
      assert.equal(creativePlan.needsSearch, false);
      assert.equal(fetchCalled, false, 'Creative non-recipient doc type should skip planner LLM call');

      const letterPlan = await planWebSearch('complaint office issue', {
        docTypeId: 'billing_dispute',
      });
      assert.equal(fetchCalled, true);
      assert.equal(letterPlan.needsSearch, false);
      assert.deepEqual(letterPlan.queries, []);
    },
  );
});

test('POST /api/understand respects auto classification, model-decided missingFacts count, and preserves answered facts', async () => {
  let callIndex = 0;

  await withMockFetch(
    async () => {
      callIndex++;
      if (callIndex === 1) {
        return Response.json({
          choices: [{ message: { content: JSON.stringify({ needsSearch: false, queries: [] }) } }],
        });
      }

      if (callIndex === 2) {
        // Round 0: auto-detect formal_application and ask 3 situation-specific questions (not capped at 2)
        return Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  detectedDocTypeId: 'formal_application',
                  docTypeConfidence: 0.95,
                  extractedFacts: [
                    {
                      key: 'applicantName',
                      label: 'Name',
                      value: 'Harsh Aghara',
                      evidenceSnippet: 'Harsh Aghara',
                      confidence: 0.98,
                      status: 'extracted',
                    },
                  ],
                  missingFacts: [
                    { key: 'rollNumber', label: 'Roll No', question: 'What is your Roll Number?', required: false },
                    { key: 'semester', label: 'Semester', question: 'Which semester?', required: false },
                    { key: 'resumeDate', label: 'Date', question: 'When will you resume?', required: false },
                  ],
                }),
              },
            },
          ],
        });
      }

      if (callIndex === 3) {
        return Response.json({
          choices: [{ message: { content: JSON.stringify({ needsSearch: false, queries: [] }) } }],
        });
      }

      // Round 1: answer provided via answers record; verify answered facts & previousCase facts are preserved
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                detectedDocTypeId: 'formal_application',
                docTypeConfidence: 0.96,
                extractedFacts: [
                  {
                    key: 'rollNumber',
                    label: 'Roll No',
                    value: '2024CSE042',
                    evidenceSnippet: '2024CSE042',
                    confidence: 0.99,
                    status: 'confirmed',
                  },
                ],
                missingFacts: [
                  { key: 'rollNumber', label: 'Roll No', question: 'What is your Roll Number?', required: false },
                ],
              }),
            },
          },
        ],
      });
    },
    async () => {
      const round0Req = createRequest('http://localhost:3000/api/understand', 'POST', {
        docTypeId: 'auto',
        customBrief: 'My name is Harsh Aghara. Write a letter to my CSE HOD for late semester registration.',
        segments: [],
        docs: [],
        inputLang: 'en-IN',
      });

      const round0Res = await understandPost(round0Req);
      assert.equal(round0Res.status, 200);
      const round0Case = await round0Res.json();

      assert.equal(round0Case.docType, 'formal_application');
      assert.equal(round0Case.docTypeSource, 'auto');
      assert.equal(round0Case.facts.length, 1);
      assert.equal(round0Case.facts[0].key, 'applicantName');
      assert.equal(round0Case.missing.length, 3, 'All 3 model-selected questions should be preserved');

      const round1Req = createRequest('http://localhost:3000/api/understand', 'POST', {
        docTypeId: round0Case.docType,
        customBrief: round0Case.customBrief,
        segments: round0Case.segments,
        docs: round0Case.docs,
        inputLang: round0Case.inputLang,
        previousCase: round0Case,
        answers: { rollNumber: '2024CSE042' },
      });

      const round1Res = await understandPost(round1Req);
      assert.equal(round1Res.status, 200);
      const round1Case = await round1Res.json();

      assert.equal(round1Case.facts.some((f: { key: string; value: string }) => f.key === 'applicantName' && f.value === 'Harsh Aghara'), true);
      assert.equal(round1Case.facts.some((f: { key: string; value: string }) => f.key === 'rollNumber' && f.value === '2024CSE042'), true);
      assert.equal(round1Case.missing.length, 0, 'Already-answered keys should not be re-asked');
    },
  );
});

test('POST /api/draft verifies new identifiers/dates introduced via edit instruction', async () => {
  await withMockFetch(
    async () =>
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                blocks: [
                  { role: 'date', text: '30 December 2026' },
                  { role: 'body', text: 'My MIS number is 112415076. Kindly approve my late registration.' },
                ],
              }),
            },
          },
        ],
      }),
    async () => {
      const req = createRequest('http://localhost:3000/api/draft', 'POST', {
        case: {
          caseId: 'case_edit_1',
          docType: 'formal_application',
          docTypeSource: 'auto',
          params: {},
          inputLang: 'en-IN',
          segments: [],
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
        instruction: 'Change date to 30 December 2026 and include MIS number 112415076',
        currentDraft: {
          caseId: 'case_edit_1',
          version: 1,
          lang: 'en-IN',
          docType: 'formal_application',
          layout: 'letter',
          tone: { id: 'formal' },
          blocks: [
            { id: 'b1', role: 'date', text: '2026-11-28', evidenceIds: [], grounding: 'verified' },
            { id: 'b2', role: 'body', text: 'Kindly approve my late registration.', evidenceIds: [], grounding: 'verified' },
          ],
        },
      });

      const res = await draftPost(req);
      assert.equal(res.status, 200);
      const frames = (await res.text()).trim().split('\n').map((l) => JSON.parse(l));
      const doneFrame = frames.find((f) => f.type === 'done');
      assert.ok(doneFrame);
      assert.equal(doneFrame.draft.blocks[0].grounding, 'verified');
      assert.equal(doneFrame.draft.blocks[1].grounding, 'verified');
    },
  );
});

test('PATCH /api/me/profile enforces Zod validation for profile fields and trims valid data', async () => {
  const stored: ProfileSync = {
    userProfile: {
      fullName: 'Initial User',
      email: '',
      phone: '',
      address: '',
      designation: '',
      organization: '',
    },
    prefs: {
      uiLang: 'en-IN',
      dictationLang: 'auto',
      letterLang: 'same',
      tone: { id: 'formal' },
      lastDocType: 'grievance',
    },
    theme: 'light',
    editorViewMode: 'single',
  };

  const mockProfileRepo: ProfileRepository = {
    async getProfile() {
      return stored;
    },
    async updateProfile(_userId, input) {
      stored.userProfile = { ...stored.userProfile, ...input.userProfile };
      if (input.avatarUrl !== undefined) {
        stored.avatarUrl = input.avatarUrl || null;
      }
      if (input.otherProfiles !== undefined) {
        stored.otherProfiles = input.otherProfiles;
      }
      if (input.activeProfileId !== undefined) {
        stored.activeProfileId = input.activeProfileId;
      }
      return stored;
    },
  };

  setProfileRepoForTesting(mockProfileRepo);
  try {
    const badEmailRes = await profilePatch(
      createRequest('http://localhost:3000/api/me/profile', 'PATCH', {
        userProfile: { fullName: 'Ramesh Verma', email: 'bad-email' },
      }),
    );
    assert.equal(badEmailRes.status, 400);
    assert.equal((await badEmailRes.json()).code, 'VALIDATION_FAILED');

    const badPhoneRes = await profilePatch(
      createRequest('http://localhost:3000/api/me/profile', 'PATCH', {
        userProfile: { fullName: 'Ramesh Verma', phone: '123' },
      }),
    );
    assert.equal(badPhoneRes.status, 400);
    assert.equal((await badPhoneRes.json()).code, 'VALIDATION_FAILED');

    const blankNameRes = await profilePatch(
      createRequest('http://localhost:3000/api/me/profile', 'PATCH', {
        userProfile: { fullName: '   ' },
      }),
    );
    assert.equal(blankNameRes.status, 400);
    assert.equal((await blankNameRes.json()).code, 'VALIDATION_FAILED');

    const okRes = await profilePatch(
      createRequest('http://localhost:3000/api/me/profile', 'PATCH', {
        userProfile: {
          fullName: '  Ramesh Verma  ',
          email: ' ramesh@example.com ',
          phone: ' +91 98765 43210 ',
        },
      }),
    );
    assert.equal(okRes.status, 200);
    const body = await okRes.json();
    assert.equal(body.userProfile.fullName, 'Ramesh Verma');
    assert.equal(body.userProfile.email, 'ramesh@example.com');
    assert.equal(body.userProfile.phone, '+91 98765 43210');

    const multiProfileRes = await profilePatch(
      createRequest(
        'http://localhost:3000/api/me/profile',
        'PATCH',
        {
          otherProfiles: [
            {
              id: 'client-1',
              fullName: '  Kavita Rao  ',
              email: 'kavita@example.com',
              phone: '+91 91234 56789',
              address: '10 Residency Road',
              designation: 'Founder',
              organization: 'Rao Studio',
            },
          ],
          activeProfileId: 'client-1',
        },
        { 'x-forwarded-for': '10.0.0.99', 'x-test-user-id': 'user_multi_profile_test' },
      ),
    );
    assert.equal(multiProfileRes.status, 200);
    const multiBody = await multiProfileRes.json();
    assert.equal(multiBody.otherProfiles.length, 1);
    assert.equal(multiBody.otherProfiles[0].fullName, 'Kavita Rao');
    assert.equal(multiBody.activeProfileId, 'client-1');

    const badAvatarRes = await profilePatch(
      createRequest('http://localhost:3000/api/me/profile', 'PATCH', {
        avatarUrl: 'javascript:alert(1)',
      }),
    );
    assert.equal(badAvatarRes.status, 400);
    assert.equal((await badAvatarRes.json()).code, 'VALIDATION_FAILED');

    const svgAvatarRes = await profilePatch(
      createRequest('http://localhost:3000/api/me/profile', 'PATCH', {
        avatarUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      }),
    );
    assert.equal(svgAvatarRes.status, 400);
    assert.equal((await svgAvatarRes.json()).code, 'VALIDATION_FAILED');

    const validDataAvatarRes = await profilePatch(
      createRequest('http://localhost:3000/api/me/profile', 'PATCH', {
        avatarUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
      }),
    );
    assert.equal(validDataAvatarRes.status, 200);
    assert.equal(
      (await validDataAvatarRes.json()).avatarUrl,
      'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
    );

    const resetAvatarRes = await profilePatch(
      createRequest('http://localhost:3000/api/me/profile', 'PATCH', {
        avatarUrl: '',
      }),
    );
    assert.equal(resetAvatarRes.status, 200);
    assert.equal((await resetAvatarRes.json()).avatarUrl, null);
  } finally {
    setProfileRepoForTesting(null);
  }
});

// ── 8. Multi-Attachment Security & Intelligence Integration Tests ─────────────

test('POST /api/vision blocks .zip, renamed ZIPs, encrypted PDFs, and >10-page PDFs before Sarvam is called', async () => {
  let upstreamFetchCalled = false;

  await withMockFetch(
    async () => {
      upstreamFetchCalled = true;
      return Response.json({ job_id: 'should_not_reach' });
    },
    async () => {
      // 1. Direct .zip upload
      const zipForm = new FormData();
      zipForm.append(
        'file',
        new Blob([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])], { type: 'application/zip' }),
        'docs.zip',
      );
      const zipRes = await visionPost(
        new Request('http://localhost:3000/api/vision', { method: 'POST', body: zipForm }),
      );
      assert.equal(zipRes.status, 400);
      assert.equal((await zipRes.json()).code, 'FILE_UNSUPPORTED');

      // 2. Renamed ZIP disguised as .pdf
      const spoofForm = new FormData();
      spoofForm.append(
        'file',
        new Blob([new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])], { type: 'application/pdf' }),
        'fake_bill.pdf',
      );
      const spoofRes = await visionPost(
        new Request('http://localhost:3000/api/vision', { method: 'POST', body: spoofForm }),
      );
      assert.equal(spoofRes.status, 400);
      assert.equal((await spoofRes.json()).code, 'FILE_UNSUPPORTED');

      // 3. Oversized 250-page PDF
      const hugePdfBytes = new TextEncoder().encode(
        '%PDF-1.4\n1 0 obj << /Type /Pages /Count 250 /Kids [] >> endobj\n%%EOF',
      );
      const hugeForm = new FormData();
      hugeForm.append('file', new Blob([hugePdfBytes], { type: 'application/pdf' }), 'ledger.pdf');
      const hugeRes = await visionPost(
        new Request('http://localhost:3000/api/vision', { method: 'POST', body: hugeForm }),
      );
      assert.equal(hugeRes.status, 400);
      const hugeData = await hugeRes.json();
      assert.equal(hugeData.code, 'FILE_UNSUPPORTED');
      assert.match(hugeData.message, /250 pages/);

      // 4. Encrypted PDF
      const encBytes = new TextEncoder().encode(
        '%PDF-1.7\n1 0 obj << /Type /Pages /Count 2 >> endobj\ntrailer << /Encrypt 4 0 R >>',
      );
      const encForm = new FormData();
      encForm.append('file', new Blob([encBytes], { type: 'application/pdf' }), 'locked.pdf');
      const encRes = await visionPost(
        new Request('http://localhost:3000/api/vision', { method: 'POST', body: encForm }),
      );
      assert.equal(encRes.status, 400);
      assert.equal((await encRes.json()).code, 'FILE_UNSUPPORTED');
      assert.equal(upstreamFetchCalled, false, 'Sarvam API must never be called for blocked payloads');
    },
  );
});

test('POST /api/understand rejects >5 attachments and merges doc contacts + senderProfile + multi-doc budget', async () => {
  const tooManyDocs = Array.from({ length: 6 }, (_, i) => ({
    id: `doc_${i + 1}`,
    name: `file_${i + 1}.pdf`,
    pages: 1,
    markdown: 'Content',
  }));
  const overCapRes = await understandPost(
    createRequest('http://localhost:3000/api/understand', 'POST', {
      docTypeId: 'auto',
      segments: [],
      docs: tooManyDocs,
      inputLang: 'en-IN',
    }),
  );
  assert.equal(overCapRes.status, 400);
  assert.equal((await overCapRes.json()).code, 'VALIDATION_FAILED');

  let llmCallIndex = 0;
  let capturedSearchUserPrompt = '';
  let capturedUnderstandUserPrompt = '';

  await withMockFetch(
    async (_url, init) => {
      llmCallIndex++;
      const body = JSON.parse(String(init?.body || '{}')) as {
        messages?: Array<{ content: string }>;
      };
      const userMsg = body.messages?.[1]?.content || '';

      if (llmCallIndex === 1) {
        capturedSearchUserPrompt = userMsg;
        return Response.json({
          choices: [{ message: { content: JSON.stringify({ needsSearch: false, queries: [] }) } }],
        });
      }

      capturedUnderstandUserPrompt = userMsg;
      const totalTokens = (body.messages || []).reduce((s, m) => s + estimateTokens(m.content), 0);
      assert.ok(totalTokens < 30_000, `Multi-doc understand prompt exceeded budget (${totalTokens})`);

      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                detectedDocTypeId: 'billing_dispute',
                docTypeConfidence: 0.94,
                extractedFacts: [
                  {
                    key: 'complainantName',
                    label: 'Name',
                    value: 'Rohan Mehta',
                    evidenceSnippet: 'Rohan Mehta',
                    confidence: 0.99,
                    status: 'confirmed',
                  },
                ],
                missingFacts: [],
              }),
            },
          },
        ],
      });
    },
    async () => {
      const denseDocs = Array.from({ length: 5 }, (_, i) => ({
        id: `doc_${i + 1}`,
        name: `attachment_${i + 1}.pdf`,
        pages: 4,
        markdown:
          i === 0
            ? `BESCOM Electricity Bill\nSupport: billing@bescom.gov.in\n${'Line item detail. '.repeat(600)}`
            : `Document ${i + 1} details. ${'Clause body. '.repeat(600)}`,
      }));

      const res = await understandPost(
        createRequest('http://localhost:3000/api/understand', 'POST', {
          docTypeId: 'auto',
          customBrief: 'Dispute this bill',
          segments: [],
          docs: denseDocs,
          inputLang: 'en-IN',
          senderProfile: {
            fullName: 'Rohan Mehta',
            phone: '9876501234',
            email: 'rohan@example.com',
            address: 'Indiranagar, Bengaluru',
          },
          draftingForSelf: true,
        }, { 'x-test-user-id': 'user_multidoc_understand' }),
      );
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.docType, 'billing_dispute');
      assert.ok(data.contacts.some((c: { email: string }) => c.email === 'billing@bescom.gov.in'));
      assert.ok(data.facts.some((f: { value: string }) => f.value === 'Rohan Mehta'));
      assert.match(capturedSearchUserPrompt, /BESCOM Electricity Bill/);
      assert.match(capturedUnderstandUserPrompt, /<sender_profile>/);
      assert.match(capturedUnderstandUserPrompt, /attachment_5\.pdf/);
    },
  );
});

test('POST /api/draft passes attachment manifest and preserves senderProfile grounding as verified', async () => {
  let capturedDraftUserPrompt = '';

  await withMockFetch(
    async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}')) as {
        messages?: Array<{ content: string }>;
      };
      capturedDraftUserPrompt = body.messages?.[1]?.content || '';
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                blocks: [
                  { role: 'sender', text: 'Rohan Mehta\nPhone: 9876501234' },
                  {
                    role: 'body',
                    text: 'Disputing bill ₹14,280 on account 10928374.',
                    evidenceSnippet: '10928374',
                  },
                  { role: 'enclosures', text: '1. electricity_bill.pdf\n2. upi_receipt.jpg' },
                ],
              }),
            },
          },
        ],
      });
    },
    async () => {
      const req = createRequest('http://localhost:3000/api/draft', 'POST', {
        case: {
          caseId: 'case_multi_draft',
          docType: 'billing_dispute',
          docTypeSource: 'user',
          params: {},
          inputLang: 'en-IN',
          segments: [],
          evidence: [{ id: 'ev_1', kind: 'document', docId: 'd1', snippet: '10928374' }],
          docs: [
            { id: 'd1', name: 'electricity_bill.pdf', pages: 2, markdown: 'Account 10928374 Amount ₹14,280' },
            { id: 'd2', name: 'upi_receipt.jpg', pages: 1, markdown: 'Paid ₹2,100' },
          ],
          facts: [{ key: 'acc', label: 'Account', value: '10928374', evidenceIds: ['ev_1'], confidence: 1, status: 'confirmed' }],
          missing: [],
          contacts: [],
          round: 0,
        },
        letterLang: 'en-IN',
        tone: { id: 'formal' },
        params: {},
        today: '2026-11-29',
        senderProfile: {
          fullName: 'Rohan Mehta',
          phone: '9876501234',
        },
      }, { 'x-test-user-id': 'user_multidoc_draft' });

      const res = await draftPost(req);
      assert.equal(res.status, 200);
      const frames = (await res.text()).trim().split('\n').map((l) => JSON.parse(l));
      const doneFrame = frames.find((f) => f.type === 'done');
      assert.ok(doneFrame);
      assert.match(capturedDraftUserPrompt, /ATTACHED DOCUMENTS/);
      assert.match(capturedDraftUserPrompt, /electricity_bill\.pdf/);
      assert.equal(doneFrame.draft.blocks[0].grounding, 'verified');
      assert.equal(doneFrame.draft.blocks[1].grounding, 'verified');
      assert.equal(doneFrame.draft.blocks[2].role, 'enclosures');
    },
  );
});

test('GET /api/health reports feature availability and treats placeholders as unset', async () => {
  const prevSarvam = process.env.SARVAM_API_KEY;
  const prevGoogleId = process.env.GOOGLE_CLIENT_ID;
  const prevGoogleSecret = process.env.GOOGLE_CLIENT_SECRET;
  const prevSearch = process.env.SEARCH_API_KEY;

  try {
    process.env.SARVAM_API_KEY = 'your_sarvam_api_key_here';
    process.env.GOOGLE_CLIENT_ID = '';
    process.env.GOOGLE_CLIENT_SECRET = '';
    delete process.env.SEARCH_API_KEY;

    const res = await healthGet();
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.deepEqual(data.features, {
      googleAuth: false,
      sarvamAi: false,
      recipientSearch: false,
    });

    const testUserHeader = { 'x-test-user-id': 'user_nokey_test' };

    const understandRes = await understandPost(
      createRequest(
        'http://localhost:3000/api/understand',
        'POST',
        {
          docTypeId: 'grievance',
          segments: [{ id: 's1', startMs: 0, endMs: 0, text: 'hello', lang: 'en-IN' }],
          docs: [],
          inputLang: 'en-IN',
        },
        testUserHeader,
      ),
    );
    assert.equal(understandRes.status, 500);
    const errBody = await understandRes.json();
    assert.match(errBody.message, /SARVAM_API_KEY is not set/);

    const draftRes = await draftPost(
      createRequest(
        'http://localhost:3000/api/draft',
        'POST',
        {
          case: {
            caseId: 'case_nokey',
            docType: 'general_letter',
            docTypeSource: 'user',
            params: {},
            inputLang: 'en-IN',
            segments: [],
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
          today: '2026-11-30',
        },
        testUserHeader,
      ),
    );
    const draftFrames = (await draftRes.text())
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const draftErr = draftFrames.find((f) => f.type === 'error');
    assert.ok(draftErr);
    assert.match(draftErr.error.message, /SARVAM_API_KEY is not set/);

    const translateRes = await translatePost(
      createRequest(
        'http://localhost:3000/api/translate',
        'POST',
        {
          draft: {
            caseId: 'case_nokey_tr',
            version: 1,
            lang: 'en-IN',
            docType: 'general_letter',
            layout: 'letter',
            tone: { id: 'formal' },
            blocks: [{ id: 'b1', role: 'body', text: 'Hello', evidenceIds: [], grounding: 'verified' }],
          },
          targetLang: 'hi-IN',
        },
        testUserHeader,
      ),
    );
    assert.equal(translateRes.status, 500);
    assert.match((await translateRes.json()).message, /SARVAM_API_KEY is not set/);

    const ttsRes = await ttsPost(
      createRequest(
        'http://localhost:3000/api/tts',
        'POST',
        {
          text: 'Hello',
          lang: 'en-IN',
        },
        testUserHeader,
      ),
    );
    assert.equal(ttsRes.status, 500);
    assert.match((await ttsRes.json()).message, /SARVAM_API_KEY is not set/);
  } finally {
    process.env.SARVAM_API_KEY = prevSarvam;
    process.env.GOOGLE_CLIENT_ID = prevGoogleId;
    process.env.GOOGLE_CLIENT_SECRET = prevGoogleSecret;
    process.env.SEARCH_API_KEY = prevSearch;
  }
});

test('POST /api/command handles deterministic shortcuts with zero upstream LLM calls', async () => {
  const { POST: commandPost } = await import('../src/app/api/command/route.ts');
  const testUserHeader = { 'x-test-user': 'user_cmd_test' };
  const origFetch = globalThis.fetch;
  let fetchCalled = false;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    throw new Error('fetch should not be called');
  }) as typeof fetch;

  try {
    const res = await commandPost(
      createRequest(
        'http://localhost:3000/api/command',
        'POST',
        {
          text: 'Translate to Hindi',
          draft: {
            caseId: 'c_det',
            version: 1,
            lang: 'en-IN',
            docType: 'general_letter',
            layout: 'letter',
            tone: { id: 'formal' },
            blocks: [{ id: 'b1', role: 'body', text: 'Hello', evidenceIds: [], grounding: 'verified' }],
          },
          case: {
            caseId: 'c_det',
            docType: 'general_letter',
            docTypeSource: 'user',
            inputLang: 'en-IN',
            segments: [],
            docs: [],
            params: {},
            facts: [],
            evidence: [],
            missing: [],
            conflicts: [],
            contacts: [],
            round: 0,
          },
        },
        testUserHeader,
      ),
    );
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.intent, 'TRANSLATE');
    assert.equal(data.targetLang, 'hi-IN');
    assert.equal(fetchCalled, false);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('BYOK X-Munshi-Ai-Config header routes /api/translate to Google Translate and /api/draft to OpenAI', async () => {
  const { POST: translatePost } = await import('../src/app/api/translate/route.ts');
  const { POST: draftPost } = await import('../src/app/api/draft/route.ts');
  const { setSessionResolverForTesting } = await import('../src/server/middleware.ts');
  setSessionResolverForTesting(async () => ({
    userId: `user_byok_${Date.now()}`,
    userEmail: 'byok@example.com',
  }));
  const testUserHeader = { 'x-test-user': 'user_byok_test' };
  const origFetch = globalThis.fetch;
  const calledUrls: string[] = [];
  let seenAuthHeader = '';

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calledUrls.push(url);
    const headers = new Headers(init?.headers || {});
    if (headers.get('Authorization')) {
      seenAuthHeader = headers.get('Authorization') || '';
    }

    if (url.includes('translation.googleapis.com')) {
      return new Response(
        JSON.stringify({ data: { translations: [{ translatedText: 'नमस्ते' }] } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (url.includes('api.openai.com')) {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  blocks: [{ role: 'body', text: 'Updated via OpenAI BYOK' }],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    throw new Error(`Unexpected URL: ${url}`);
  }) as typeof fetch;

  try {
    const aiHeader = Buffer.from(
      JSON.stringify({
        preferences: {
          llmProvider: 'openai',
          llmModel: 'gpt-4o-mini',
          translateProvider: 'google',
        },
        keys: {
          openai: 'sk-test-openai-byok',
          google: 'AIza-test-google-byok',
        },
      }),
    ).toString('base64');

    const trRes = await translatePost(
      createRequest(
        'http://localhost:3000/api/translate',
        'POST',
        {
          draft: {
            caseId: 'c_byok',
            version: 1,
            lang: 'en-IN',
            docType: 'general_letter',
            layout: 'letter',
            tone: { id: 'formal' },
            blocks: [{ id: 'b1', role: 'body', text: 'Hello', evidenceIds: [], grounding: 'verified' }],
          },
          targetLang: 'hi-IN',
        },
        { ...testUserHeader, 'x-munshi-ai-config': aiHeader },
      ),
    );
    assert.equal(trRes.status, 200);
    const trBody = await trRes.json();
    assert.equal(trBody.blocks[0].text, 'नमस्ते');
    assert.ok(calledUrls.some((u) => u.includes('translation.googleapis.com')));

    const drRes = await draftPost(
      createRequest(
        'http://localhost:3000/api/draft',
        'POST',
        {
          case: {
            caseId: 'c_byok',
            docType: 'general_letter',
            docTypeSource: 'user',
            inputLang: 'en-IN',
            segments: [{ id: 's1', text: 'Write a short note', lang: 'en-IN', startMs: 0, endMs: 1000 }],
            docs: [],
            params: {},
            facts: [],
            evidence: [],
            missing: [],
            conflicts: [],
            contacts: [],
            round: 0,
          },
          letterLang: 'en-IN',
          tone: { id: 'formal' },
          params: {},
          today: '2026-12-05',
        },
        { ...testUserHeader, 'x-munshi-ai-config': aiHeader },
      ),
    );
    assert.equal(drRes.status, 200);
    const ndjson = await drRes.text();
    assert.ok(ndjson.includes('Updated via OpenAI BYOK'));
    assert.ok(calledUrls.some((u) => u.includes('api.openai.com')));
    assert.equal(seenAuthHeader, 'Bearer sk-test-openai-byok');
  } finally {
    globalThis.fetch = origFetch;
  }
});
