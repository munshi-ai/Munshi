/**
 * Case state processor and understanding pipeline.
 */
import { callLlm } from './providers/llm';
import { getActiveAiConfig } from './providers/resolve';
import {
  buildUnderstandSystemPrompt,
  buildUnderstandUserPrompt,
  UnderstandLlmOutputSchema,
  type UnderstandLlmOutput,
} from './prompts/understand';
import {
  type CaseState,
  type Fact,
  type Evidence,
  type MissingFact,
  type UnderstandRequest,
} from '@/contracts';
import { getDocType } from '@/config/doctypes';
import { extractContactsFromText, verifyEvidenceSnippet } from './extract';
import { detectScriptLanguage, translateText } from './providers/translate';
import { planWebSearch } from './search/planner';
import { searchWebForGrounding } from './search';
import { type Contact } from '@/contracts';
import { log } from './logger';
import {
  MAX_SEARCH_CONTEXT_CHARS,
  MAX_SEARCH_SNIPPET_CHARS,
  estimateTokens,
  getModelContextWindow,
  sanitizeOcrMarkdown,
  truncatePreserveEnds,
} from './text-budget';

export async function processUnderstand(
  request: UnderstandRequest,
): Promise<CaseState> {
  const {
    docTypeId,
    customBrief,
    params = {},
    segments,
    docs,
    inputLang,
    previousCase,
    answers,
    senderProfile,
    draftingForSelf = true,
  } = request;

  // Determine current round
  const prevRound = previousCase?.round ?? 0;
  const currentRound = answers ? prevRound + 1 : prevRound;

  // Sanitize incoming documents defensively so raw blobs never bloat LLM prompts
  const sanitizedDocs = docs.map((d) => {
    const cleaned = sanitizeOcrMarkdown(d.markdown);
    if (d.markdown.length > cleaned.length) {
      log.warn(
        `Sanitized oversized document markdown before understand (originalChars=${d.markdown.length}, finalChars=${cleaned.length})`,
        { route: '/api/understand' },
      );
    }
    return cleaned === d.markdown ? d : { ...d, markdown: cleaned };
  });

  // Extract contacts deterministically from every attached document
  const docContacts: Contact[] = [];
  for (const d of sanitizedDocs) {
    const extracted = extractContactsFromText(d.markdown, d.id);
    for (const c of extracted.contacts) {
      if (!docContacts.some((existing) => existing.email === c.email)) {
        docContacts.push(c);
      }
    }
  }

  // Combine full source text for verbatim verification (deduplicate if customBrief mirrors a single segment)
  const speechText = segments.map((s) => s.text).join(' ');
  const docsText = sanitizedDocs.map((d) => d.markdown).join('\n');
  const answersText = answers ? Object.values(answers).join('\n') : '';
  const profileText =
    draftingForSelf && senderProfile
      ? Object.values(senderProfile)
          .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
          .join('\n')
      : '';
  const userInputText =
    speechText && customBrief && speechText.trim() === customBrief.trim()
      ? customBrief.trim()
      : [speechText, customBrief].filter(Boolean).join(' ').trim();

  // 1. Dynamic Web Search Grounding (use attachment header hints if user prompt is brief or empty)
  let webGroundingContext = '';
  const webContacts: Contact[] = [];

  const docHeaderHint =
    sanitizedDocs.length > 0
      ? sanitizedDocs
          .map((d) => d.markdown.slice(0, 350).replace(/\s+/g, ' ').trim())
          .filter(Boolean)
          .join(' | ')
          .slice(0, 600)
      : '';
  const searchPlannerInput =
    userInputText.length >= 80
      ? userInputText
      : [userInputText, docHeaderHint].filter(Boolean).join('\n').trim();

  const executedSearchQueries = new Set<string>();
  const appendSearchResultsToContext = (
    searchResults: PromiseSettledResult<Awaited<ReturnType<typeof searchWebForGrounding>>>[],
    targetEntity?: string,
  ): string => {
    const answersList: string[] = [];
    const snippetsList: string[] = [];
    const liveExcerptsList: string[] = [];

    for (const res of searchResults) {
      if (res.status === 'fulfilled') {
        const data = res.value;
        if (data.answer) {
          answersList.push(truncatePreserveEnds(data.answer, MAX_SEARCH_SNIPPET_CHARS));
        }
        if (data.liveExcerpts && data.liveExcerpts.length > 0) {
          for (const ex of data.liveExcerpts) {
            liveExcerptsList.push(truncatePreserveEnds(ex, MAX_SEARCH_SNIPPET_CHARS * 2));
          }
        }
        for (const r of data.results) {
          if (r.snippet) {
            snippetsList.push(
              `[${r.title}]: ${truncatePreserveEnds(r.snippet, MAX_SEARCH_SNIPPET_CHARS)}`,
            );
          }
        }
        for (const c of data.contacts) {
          if (!webContacts.some((existing) => existing.email === c.email)) {
            webContacts.push(c);
          }
        }
      }
    }

    if (answersList.length === 0 && snippetsList.length === 0 && liveExcerptsList.length === 0) {
      return '';
    }

    const rawContext = [
      '=== VERIFIED INTERNET SEARCH CONTEXT ===',
      targetEntity ? `Target Entity: "${targetEntity}"` : '',
      liveExcerptsList.length > 0 ? `Live Official Pages (Most Current):\n${liveExcerptsList.slice(0, 3).join('\n\n')}` : '',
      answersList.length > 0 ? `Synthesized Facts:\n${answersList.join('\n\n')}` : '',
      snippetsList.length > 0 ? `Web Sources:\n${snippetsList.slice(0, 4).join('\n\n')}` : '',
      '=== END INTERNET SEARCH CONTEXT ===',
    ]
      .filter(Boolean)
      .join('\n\n');
    return truncatePreserveEnds(rawContext, MAX_SEARCH_CONTEXT_CHARS);
  };

  if (searchPlannerInput && (await import('./env')).isEnvConfigured('SEARCH_API_KEY')) {
    try {
      const searchPlan = await planWebSearch(searchPlannerInput, { docTypeId });
      if (searchPlan.needsSearch && searchPlan.queries.length > 0) {
        const initialQueries = searchPlan.queries.slice(0, 3);
        initialQueries.forEach((q) => executedSearchQueries.add(q.toLowerCase()));
        const searchResults = await Promise.allSettled(
          initialQueries.map((q) =>
            searchWebForGrounding(q, { targetEntity: searchPlan.targetEntity }),
          ),
        );
        webGroundingContext = appendSearchResultsToContext(searchResults, searchPlan.targetEntity);
      }
    } catch (err) {
      console.warn('Web grounding skipped due to error:', err);
    }
  }

  let allSourceText = [
    speechText,
    customBrief,
    docsText,
    answersText,
    profileText,
    webGroundingContext,
  ]
    .filter(Boolean)
    .join('\n');

  // Call LLM with strict context-window budget enforcement
  const systemPrompt = buildUnderstandSystemPrompt({ docTypeId });
  const maxCompletionTokens = 2048;
  const safetyMarginTokens = 2000;
  const maxUserTokens = Math.max(
    2000,
    getModelContextWindow(getActiveAiConfig().llm.model) -
      maxCompletionTokens -
      safetyMarginTokens -
      estimateTokens(systemPrompt),
  );

  const userPrompt = buildUnderstandUserPrompt({
    docTypeId,
    customBrief,
    segments,
    docs: sanitizedDocs,
    inputLang,
    answers,
    previousFacts: previousCase?.facts,
    webGroundingContext: webGroundingContext || undefined,
    senderProfile,
    draftingForSelf,
    maxPromptTokens: maxUserTokens,
  });

  let llmResult = await callLlm<UnderstandLlmOutput>({
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    schema: UnderstandLlmOutputSchema,
    maxTokens: maxCompletionTokens,
    temperature: 0.1,
  });

  // 2. Dynamic second-chance web resolution for any follow-up questions answerable from the web
  if (
    llmResult.missingFacts.length > 0 &&
    (await import('./env')).isEnvConfigured('SEARCH_API_KEY')
  ) {
    try {
      const missingSummary = llmResult.missingFacts
        .map((mf) => `${mf.label}: ${mf.question}`)
        .join('\n');
      const entityContext = llmResult.recipientHint
        ? `Entity: ${[llmResult.recipientHint.designation, llmResult.recipientHint.dept, llmResult.recipientHint.org, llmResult.recipientHint.location].filter(Boolean).join(', ')}`
        : '';
      const followUpPlan = await planWebSearch(
        `${entityContext}\nUser Context: ${userInputText.slice(0, 300)}\nMissing Questions:\n${missingSummary}`,
        {
          docTypeId: llmResult.detectedDocTypeId || docTypeId,
          isMissingFactResolution: true,
        },
      );

      const newQueries = followUpPlan.queries
        .filter((q) => !executedSearchQueries.has(q.toLowerCase()))
        .slice(0, 2);

      if (followUpPlan.needsSearch && newQueries.length > 0) {
        const extraResults = await Promise.allSettled(
          newQueries.map((q) =>
            searchWebForGrounding(q, {
              targetEntity: followUpPlan.targetEntity || llmResult.recipientHint?.org,
            }),
          ),
        );
        const extraContext = appendSearchResultsToContext(
          extraResults,
          followUpPlan.targetEntity || llmResult.recipientHint?.org,
        );
        if (extraContext) {
          webGroundingContext = truncatePreserveEnds(
            [webGroundingContext, extraContext].filter(Boolean).join('\n\n'),
            MAX_SEARCH_CONTEXT_CHARS,
          );
          allSourceText = [
            speechText,
            customBrief,
            docsText,
            answersText,
            profileText,
            webGroundingContext,
          ]
            .filter(Boolean)
            .join('\n');
          const refreshedPrompt = buildUnderstandUserPrompt({
            docTypeId,
            customBrief,
            segments,
            docs: sanitizedDocs,
            inputLang,
            answers,
            previousFacts: previousCase?.facts,
            webGroundingContext,
            senderProfile,
            draftingForSelf,
            maxPromptTokens: maxUserTokens,
          });
          llmResult = await callLlm<UnderstandLlmOutput>({
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: refreshedPrompt },
            ],
            schema: UnderstandLlmOutputSchema,
            maxTokens: maxCompletionTokens,
            temperature: 0.1,
          });
        }
      }
    } catch (err) {
      console.warn('Second-chance web resolution skipped due to error:', err);
    }
  }

  // Determine final docType and confidence
  let finalDocType = docTypeId;
  let docTypeSource: 'user' | 'auto' = 'user';
  let docTypeConfidence: number | undefined;

  if (docTypeId === 'auto') {
    docTypeSource = 'auto';
    const candidateType = llmResult.detectedDocTypeId?.trim();
    finalDocType =
      candidateType && candidateType !== 'auto' && getDocType(candidateType)
        ? candidateType
        : 'general_letter';
    docTypeConfidence = llmResult.docTypeConfidence ?? 0.85;
  }

  // Seed evidence list with previous verified evidence so preserved facts keep valid references
  const evidenceList: Evidence[] = [...(previousCase?.evidence || [])];
  const findEvidence = (snippet: string): string => {
    if (!snippet) return '';
    // Check if matching snippet already has an Evidence object
    const existing = evidenceList.find((e) => e.snippet === snippet);
    if (existing) return existing.id;

    // Check speech segments
    const matchingSeg = segments.find((s) =>
      s.text.toLowerCase().includes(snippet.toLowerCase().trim()),
    );
    if (matchingSeg) {
      const ev: Evidence = {
        id: `ev_sp_${evidenceList.length + 1}`,
        kind: 'speech',
        segmentId: matchingSeg.id,
        snippet,
      };
      evidenceList.push(ev);
      return ev.id;
    }

    // Check docs
    const matchingDoc = sanitizedDocs.find((d) =>
      d.markdown.toLowerCase().includes(snippet.toLowerCase().trim()),
    );
    if (matchingDoc) {
      const ev: Evidence = {
        id: `ev_doc_${evidenceList.length + 1}`,
        kind: 'document',
        docId: matchingDoc.id,
        snippet,
      };
      evidenceList.push(ev);
      return ev.id;
    }

    // Check web grounding context
    if (
      webGroundingContext &&
      webGroundingContext.toLowerCase().includes(snippet.toLowerCase().trim())
    ) {
      const ev: Evidence = {
        id: `ev_web_${evidenceList.length + 1}`,
        kind: 'document',
        snippet,
      };
      evidenceList.push(ev);
      return ev.id;
    }

    // Fallback evidence
    const ev: Evidence = {
      id: `ev_gen_${evidenceList.length + 1}`,
      kind: 'speech',
      snippet,
    };
    evidenceList.push(ev);
    return ev.id;
  };

  // Filter and build validated facts (Rule: verbatim snippet check)
  const facts: Fact[] = [];
  const seenFactKeys = new Set<string>();
  const answersLower = answersText.toLowerCase();

  for (const rawFact of llmResult.extractedFacts) {
    const isVerbatim = verifyEvidenceSnippet(
      rawFact.evidenceSnippet,
      allSourceText,
    );
    const normalizedVal = rawFact.value.replace(/\s+/g, ' ').trim().toLowerCase();
    const isFromAnswer =
      Boolean(answers && rawFact.key in answers && answers[rawFact.key]?.trim()) ||
      (answersText.length > 0 &&
        (verifyEvidenceSnippet(rawFact.value, answersText) ||
          (normalizedVal.length > 0 && answersLower.includes(normalizedVal))));

    // Drop ungrounded facts whose snippet does not appear verbatim in source text or user answers
    if (!isVerbatim && !isFromAnswer && allSourceText.trim().length > 0) {
      continue;
    }

    const evId = findEvidence(rawFact.evidenceSnippet);

    const alternatives = rawFact.conflictAlternatives?.map((alt) => ({
      value: alt.value,
      evidenceIds: [findEvidence(alt.evidenceSnippet)],
    }));

    facts.push({
      key: rawFact.key,
      label: rawFact.label,
      value: rawFact.value,
      evidenceIds: evId ? [evId] : [],
      confidence: rawFact.confidence,
      status: rawFact.status,
      previousValue: rawFact.previousValue,
      alternatives,
    });
    seenFactKeys.add(rawFact.key);
  }

  // Preserve previously validated facts unless updated/replaced in this round
  if (previousCase?.facts) {
    for (const prevFact of previousCase.facts) {
      if (!seenFactKeys.has(prevFact.key)) {
        facts.push(prevFact);
        seenFactKeys.add(prevFact.key);
      }
    }
  }

  // Let the model decide which (and how many) clarifying questions are genuinely needed,
  // while deterministically suppressing any questions already answered by facts, senderProfile, or web contacts.
  const isAnsweredByProfileOrWeb = (mf: { key: string; label: string; question: string }): boolean => {
    const k = mf.key.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (seenFactKeys.has(mf.key)) return true;

    if (draftingForSelf && senderProfile) {
      const hasName = Boolean(senderProfile.fullName?.trim());
      const hasEmail = Boolean(senderProfile.email?.trim());
      const hasPhone = Boolean(senderProfile.phone?.trim());
      const hasAddress = Boolean(senderProfile.address?.trim());
      const hasDesignation = Boolean(senderProfile.designation?.trim());
      const hasOrg = Boolean(senderProfile.organization?.trim());

      if (
        hasName &&
        ['fullname', 'applicantname', 'sendername', 'employeename', 'complainantname', 'accountholder'].includes(k)
      ) {
        return true;
      }
      if (hasEmail && ['email', 'senderemail', 'applicantemail', 'youremail'].includes(k)) {
        return true;
      }
      if (hasPhone && ['phone', 'phonenumber', 'mobile', 'mobilenumber', 'contactnumber', 'senderphone'].includes(k)) {
        return true;
      }
      if (hasAddress && ['address', 'senderaddress', 'postaladdress', 'applicantaddress'].includes(k)) {
        return true;
      }
      if (hasDesignation && ['designation', 'senderdesignation', 'applicantdesignation'].includes(k)) {
        return true;
      }
      if (hasOrg && ['senderorganization', 'applicantorganization', 'yourorganization'].includes(k)) {
        return true;
      }
    }

    if (llmResult.recipientHint?.name && ['recipientname', 'authorityname', 'hodname'].includes(k)) {
      return true;
    }
    if (webContacts.length > 0 && ['recipientemail', 'authorityemail', 'contactemail'].includes(k)) {
      return true;
    }

    return false;
  };

  const missing: MissingFact[] = [];
  const docDef = getDocType(finalDocType);
  if (docDef?.grounding !== 'creative') {
    const seenMissingKeys = new Set<string>();
    for (const mf of llmResult.missingFacts) {
      const key = mf.key.trim();
      const label = mf.label.trim();
      const question = mf.question.trim();
      if (!key || !label || !question || seenMissingKeys.has(key)) continue;
      if (answers && answers[key]?.trim()) continue;
      if (isAnsweredByProfileOrWeb({ key, label, question })) continue;
      seenMissingKeys.add(key);
      missing.push({ ...mf, key, label, question });
    }

    // Safety net: ensure follow-up questions use the user's spoken/written language
    if (inputLang !== 'en-IN' && missing.length > 0) {
      await Promise.all(
        missing.map(async (mf) => {
          const questionOnlyAscii = detectScriptLanguage(mf.question) === 'en-IN';
          const labelOnlyAscii = detectScriptLanguage(mf.label) === 'en-IN';
          if (questionOnlyAscii) {
            try {
              mf.question = await translateText(mf.question, 'en-IN', inputLang);
            } catch (e) {
              console.warn('Failed to translate follow-up question to inputLang', e);
            }
          }
          if (labelOnlyAscii) {
            try {
              mf.label = await translateText(mf.label, 'en-IN', inputLang);
            } catch (e) {
              console.warn('Failed to translate follow-up label to inputLang', e);
            }
          }
        }),
      );
    }
  }

  // Custom type structure normalization
  let customDef = llmResult.customDef;
  if (finalDocType === 'custom') {
    if (!customDef) {
      customDef = {
        label: 'Custom Document',
        layout: 'prose',
        skeleton: ['title', 'body', 'closing'],
        requiredFacts: [],
        sendable: false,
        hasRecipient: false,
      };
    } else {
      const isEmailOrLetter =
        customDef.layout === 'email' || customDef.layout === 'letter';
      customDef = {
        ...customDef,
        sendable: customDef.sendable ?? isEmailOrLetter,
        hasRecipient: customDef.hasRecipient ?? isEmailOrLetter,
      };
    }
  }

  // Deduplicate and merge contacts (previous + document-extracted + web-verified)
  const mergedContacts: Contact[] = [];
  const seenEmails = new Set<string>();
  const seenIds = new Set<string>();
  for (const c of [...(previousCase?.contacts || []), ...docContacts, ...webContacts]) {
    if (seenEmails.has(c.email)) continue;
    seenEmails.add(c.email);
    let uniqueId = c.id;
    while (seenIds.has(uniqueId)) {
      uniqueId = `${c.id}_${seenIds.size + 1}`;
    }
    seenIds.add(uniqueId);
    mergedContacts.push(uniqueId === c.id ? c : { ...c, id: uniqueId });
  }

  return {
    caseId: previousCase?.caseId || `case_${Date.now()}`,
    docType: finalDocType,
    docTypeSource,
    docTypeConfidence,
    customBrief,
    customDef,
    params,
    inputLang,
    segments,
    evidence: evidenceList,
    docs: sanitizedDocs,
    facts,
    missing,
    contacts: mergedContacts,
    recipientHint: llmResult.recipientHint || previousCase?.recipientHint,
    round: currentRound,
  };
}
