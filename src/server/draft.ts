/**
 * Drafting engine and streaming generator.
 */
import { callLlm } from './providers/llm';
import { getActiveAiConfig } from './providers/resolve';
import { translateText, checkScriptMismatch } from './providers/translate';
import {
  buildDraftPrompt,
  DraftLlmOutputSchema,
  shouldIncludeAttachmentsForEdit,
  type DraftLlmOutput,
} from './prompts/draft';
import {
  type BlockRole,
  type Draft,
  type DraftBlock,
  type DraftRequest,
  type DraftEvent,
  BlockRoleSchema,
} from '@/contracts';
import { getDocType } from '@/config/doctypes';
import { verifyEvidenceSnippet } from './extract';
import { verifyBlockGrounding, ensureDisclaimerBlock } from './grounding';
import { defaultDocumentContextBuilder } from './context/builder';
import { getModelContextWindow } from './text-budget';

function extractStreamingBlockRole(jsonBuffer: string): {
  role?: BlockRole;
  blockCount: number;
} | null {
  const roleMatches = Array.from(jsonBuffer.matchAll(/"role"\s*:\s*"([^"]+)"/g));
  if (roleMatches.length === 0) return null;

  const lastRoleRaw = roleMatches[roleMatches.length - 1]?.[1];
  const parsedRole = BlockRoleSchema.safeParse(lastRoleRaw);
  return {
    role: parsedRole.success ? parsedRole.data : undefined,
    blockCount: roleMatches.length,
  };
}

export async function streamGenerateDraft(
  request: DraftRequest,
  onEvent: (event: DraftEvent) => void,
  signal?: AbortSignal,
): Promise<{
  draft: Draft;
  changedBlockIds?: string[];
  events: DraftEvent[];
}> {
  const {
    case: caseState,
    letterLang,
    tone,
    params,
    today,
    mode,
    instruction,
    toneChange,
    currentDraft,
    senderProfile,
  } = request;

  const docDef = getDocType(caseState.docType);
  const layout = caseState.customDef?.layout || docDef?.layout || 'letter';
  const groundingPolicy = docDef?.grounding || 'facts';
  const needsDisclaimer = Boolean(docDef?.disclaimer);

  const isPatchMode = Boolean(currentDraft && mode !== 'rewrite' && (instruction || toneChange));
  const includeDocs =
    caseState.docs &&
    caseState.docs.length > 0 &&
    (!isPatchMode || (!toneChange && shouldIncludeAttachmentsForEdit(instruction)));

  const docsBudget = Math.max(
    1_000,
    Math.floor(getModelContextWindow(getActiveAiConfig().llm.model) * 0.35),
  );
  const { formattedContext: docsContext } = includeDocs
    ? await defaultDocumentContextBuilder.buildContext({
        queryText: [
          instruction || '',
          caseState.customBrief || '',
          ...caseState.segments.map((s) => s.text),
        ]
          .filter(Boolean)
          .join(' '),
        docs: caseState.docs,
        tokenBudget: docsBudget,
      })
    : { formattedContext: '' };

  // Build prompts
  const { systemPrompt, userPrompt } = buildDraftPrompt({
    caseState,
    letterLang,
    tone,
    params,
    today,
    mode,
    instruction,
    toneChange,
    currentDraft,
    docsContext,
    senderProfile,
  });

  onEvent({ type: 'stage', stage: 'planning' });

  let lastStageKey = '';
  const llmResult = await callLlm<DraftLlmOutput>({
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    schema: DraftLlmOutputSchema,
    temperature: groundingPolicy === 'creative' ? 0.7 : 0.2,
    signal,
    onPlanning: () => {
      onEvent({ type: 'stage', stage: 'planning' });
    },
    onContentDelta: (_delta, fullContent) => {
      const progress = extractStreamingBlockRole(fullContent);
      const key = progress
        ? `${progress.blockCount}:${progress.role || ''}`
        : 'drafting';
      if (key !== lastStageKey) {
        lastStageKey = key;
        onEvent({
          type: 'stage',
          stage: 'drafting',
          role: progress?.role,
        });
      }
    },
  });

  const contactText = (caseState.contacts || [])
    .map((c) => `${c.label} ${c.email} ${c.snippet}`)
    .join(' ');
  const recipientText = caseState.recipientHint
    ? `${caseState.recipientHint.name || ''} ${caseState.recipientHint.designation || ''} ${caseState.recipientHint.org} ${caseState.recipientHint.dept || ''} ${caseState.recipientHint.location || ''}`
    : '';
  const currentDraftText = currentDraft
    ? currentDraft.blocks.map((b) => b.text).join(' ')
    : '';
  const profileValues = senderProfile
    ? Object.values(senderProfile).filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    : [];
  const profileText = profileValues.join(' ');
  const sourceText = `${caseState.customBrief || ''} ${instruction || ''} ${currentDraftText} ${caseState.segments.map((s) => s.text).join(' ')} ${caseState.docs.map((d) => d.markdown).join(' ')} ${contactText} ${recipientText} ${profileText}`;
  const userFactValues = [...caseState.facts.map((f) => f.value), ...profileValues];

  // Assemble and verify draft blocks, streaming each block as it completes
  const blocks: DraftBlock[] = [];
  const events: DraftEvent[] = [];
  const changedBlockIds: string[] = [];

  for (let i = 0; i < llmResult.blocks.length; i++) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const rawBlock = llmResult.blocks[i];
    onEvent({ type: 'stage', stage: 'verifying', role: rawBlock.role });
    const blockId = `blk_${Date.now()}_${i + 1}`;

    // Link evidence if snippet was returned (normalize whitespace for resilient matching)
    const evidenceIds: string[] = [];
    if (rawBlock.evidenceSnippet) {
      const cleanRawSnippet = rawBlock.evidenceSnippet.replace(/\s+/g, ' ').trim().toLowerCase();
      const matchingEv = caseState.evidence.find((e) => {
        const cleanEvSnippet = e.snippet.replace(/\s+/g, ' ').trim().toLowerCase();
        return (
          cleanEvSnippet === cleanRawSnippet ||
          cleanEvSnippet.includes(cleanRawSnippet) ||
          cleanRawSnippet.includes(cleanEvSnippet)
        );
      });
      if (matchingEv) {
        evidenceIds.push(matchingEv.id);
      } else if (verifyEvidenceSnippet(rawBlock.evidenceSnippet, sourceText)) {
        evidenceIds.push('ev_source');
      }
    }
    if (evidenceIds.length === 0 && instruction && currentDraft) {
      const priorBlock = currentDraft.blocks.find((b) => b.role === rawBlock.role);
      if (priorBlock?.evidenceIds?.length) {
        evidenceIds.push(...priorBlock.evidenceIds);
      } else if (priorBlock?.grounding === 'verified') {
        evidenceIds.push('ev_user_edit');
      }
    }

    let blockText = rawBlock.text;
    const scriptMismatch = checkScriptMismatch(blockText, letterLang);
    if (scriptMismatch.hasMismatch) {
      try {
        blockText = await translateText(
          blockText,
          scriptMismatch.detectedLang || 'auto',
          letterLang,
        );
      } catch (err) {
        console.warn(`Auto-translation for block ${i + 1} script mismatch failed`, err);
      }
    }

    const candidateBlock: DraftBlock = {
      id: blockId,
      role: rawBlock.role,
      text: blockText,
      evidenceIds,
      grounding: 'verified',
    };

    // Apply grounding verification
    candidateBlock.grounding = verifyBlockGrounding(
      candidateBlock,
      groundingPolicy,
      sourceText,
      userFactValues,
    );

    blocks.push(candidateBlock);
    changedBlockIds.push(blockId);
  }

  let mergedBlocks = blocks;
  let finalChangedBlockIds = changedBlockIds;

  if (isPatchMode && currentDraft && blocks.length > 0) {
    const patchResult = mergePatchedDraftBlocks(currentDraft.blocks, blocks);
    mergedBlocks = patchResult.blocks;
    finalChangedBlockIds = patchResult.changedBlockIds;
  }

  for (const b of mergedBlocks) {
    const blockEv: DraftEvent = {
      type: 'block',
      block: b,
    };
    events.push(blockEv);
    onEvent(blockEv);
  }

  // Ensure legal-style doctypes always carry a locked disclaimer block
  const finalBlocks = ensureDisclaimerBlock(mergedBlocks, needsDisclaimer);

  const newVersion = (currentDraft?.version ?? 0) + 1;
  const finalDraft: Draft = {
    caseId: caseState.caseId,
    version: newVersion,
    lang: letterLang,
    docType: caseState.docType,
    layout,
    tone: toneChange || tone,
    blocks: finalBlocks,
  };

  const doneEv: DraftEvent = {
    type: 'done',
    draft: finalDraft,
    changedBlockIds: finalChangedBlockIds,
  };
  events.push(doneEv);
  onEvent(doneEv);

  return {
    draft: finalDraft,
    changedBlockIds: finalChangedBlockIds,
    events,
  };
}

/**
 * Merges a partial/role-scoped set of updated blocks into the existing draft blocks,
 * preserving locked blocks and unaffected blocks verbatim.
 */
export function mergePatchedDraftBlocks(
  existingBlocks: DraftBlock[],
  updatedBlocks: DraftBlock[],
): { blocks: DraftBlock[]; changedBlockIds: string[] } {
  const byRoleQueue = new Map<string, DraftBlock[]>();
  for (const upd of updatedBlocks) {
    const list = byRoleQueue.get(upd.role) || [];
    list.push(upd);
    byRoleQueue.set(upd.role, list);
  }

  const merged: DraftBlock[] = [];
  const changedBlockIds: string[] = [];

  for (const existing of existingBlocks) {
    if (existing.locked) {
      merged.push(existing);
      continue;
    }

    const queue = byRoleQueue.get(existing.role);
    if (queue && queue.length > 0) {
      const replacement = queue.shift()!;
      if (replacement.text === existing.text) {
        merged.push(existing);
      } else {
        merged.push(replacement);
        changedBlockIds.push(replacement.id);
      }
    } else {
      merged.push(existing);
    }
  }

  // Append any extra newly introduced blocks (e.g. an added body paragraph or enclosures)
  for (const remaining of byRoleQueue.values()) {
    for (const extra of remaining) {
      merged.push(extra);
      changedBlockIds.push(extra.id);
    }
  }

  return { blocks: merged, changedBlockIds };
}

export async function generateDraft(request: DraftRequest): Promise<{
  draft: Draft;
  changedBlockIds?: string[];
  events: DraftEvent[];
}> {
  return streamGenerateDraft(request, () => {});
}
