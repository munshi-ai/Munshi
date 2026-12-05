/**
 * Prompt builders for drafting, editing, tone adjustment, and rewrites.
 */
import { buildToneInstruction } from './tone';
import {
  type CaseState,
  type Draft,
  type ToneChoice,
  type UserProfileContract,
  BlockRoleSchema,
} from '@/contracts';
import { getDocType } from '@/config/doctypes';
import { getLanguage } from '@/config/languages';
import {
  estimateTokens,
  fitTextToTokenBudget,
  getModelContextWindow,
} from '../text-budget';
import { buildBudgetedDocumentContext } from '../context/builder';
import { getActiveAiConfig } from '../providers/resolve';
import { inferTargetRolesFromInstruction } from '../command';
import { z } from 'zod';

export function shouldIncludeAttachmentsForEdit(instruction?: string): boolean {
  if (!instruction) return false;
  return /\b(attach|enclosure|bill|invoice|receipt|document|pdf|file|evidence|amount|number|id|reference|account|order|verify|check)\b/i.test(
    instruction,
  );
}

export const DraftLlmOutputSchema = z.object({
  blocks: z.array(
    z.object({
      role: BlockRoleSchema,
      text: z.string(),
      evidenceSnippet: z.string().optional(),
    }),
  ),
});

export type DraftLlmOutput = z.infer<typeof DraftLlmOutputSchema>;

const DOC_TYPE_STANDARDS: Record<string, string> = {
  grievance:
    'Structure: (1) Opening stating the grievance and key account/reference IDs; (2) Detailed chronological account of the issue, dates, amounts, and prior complaint/ticket references; (3) Clear statement of impact and specific redressal/action requested within a reasonable timeline.',
  billing_dispute:
    'Structure: (1) Opening citing account number, invoice/bill number, billing period, and disputed amount; (2) Itemized explanation of the billing discrepancy vs. expected charges or prior payments; (3) Request for bill rectification, refund/credit adjustment, and hold on late fees or disconnection.',
  consumer_complaint:
    'Structure: (1) Opening identifying product/service, seller/vendor, purchase date, order/receipt number, and amount paid; (2) Detailed description of defect/deficiency, warranty coverage, and prior support interactions; (3) Specific remedy sought (repair, replacement, or refund) and deadline.',
  rti:
    'Structure: Formal RTI Application. Address recipient as the Public Information Officer (PIO); cite Section 6(1) of the Right to Information Act, 2005 in the subject; present numbered, specific, unambiguous information queries with exact date ranges/references; note fee/BPL status if provided and request response within the 30-day statutory period.',
  formal_application:
    'Structure: (1) Clear statement of the application purpose and applicant credentials/reference IDs; (2) Detailed supporting grounds, relevant dates, and eligibility/context; (3) Polite request for approval/action and reference to enclosed supporting documents.',
  certificate_request:
    'Structure: (1) Request specifying the exact certificate type and applicant identifiers (name, roll/employee ID, department, service/study dates); (2) Clear reason/purpose for the request and any deadline; (3) Polite request for timely issuance.',
  internship_email:
    'Structure: (1) Clear opening stating target internship role, department, organization, and posting reference; (2) Concise yet thorough summary of academic background, relevant skills, projects, and availability dates; (3) Mention of attached resume/portfolio and polite call-to-action.',
  job_application:
    'Structure: (1) Opening naming the exact position, job reference ID, and organization; (2) In-depth alignment of experience, measurable achievements, and skills with the role (plus compensation expectation only if stated); (3) Mention of attached CV and availability for an interview.',
  leave_email:
    'Structure: (1) Clear request stating leave type, exact start/end dates, and total duration; (2) Appropriate reason/context; (3) Work handover/coverage plan during absence and contactability if urgent.',
  resignation:
    'Structure: (1) Formal notice of resignation stating position, organization, and exact last working day; (2) Sincere expression of gratitude for opportunities and growth; (3) Commitment to smooth knowledge transfer and handover.',
  recommendation_request:
    'Structure: (1) Courteous request naming target program/role and deadline; (2) Reminder of relationship, courses/projects worked on together, and key achievements to highlight; (3) Offer to share CV, SOP, and submission instructions.',
  followup:
    'Structure: (1) Reference to the original email/application subject, reference number, and exact date sent; (2) Concise recap of the pending matter or question; (3) Polite request for a status update or next steps.',
  thankyou:
    'Structure: (1) Direct expression of gratitude for the specific gesture, help, or occasion; (2) Meaningful detail on its positive impact; (3) Warm closing wish.',
  general_email:
    'Structure: (1) Clear opening stating purpose and any reference/context; (2) Well-organized, thorough body paragraphs covering all relevant facts, dates, and details; (3) Explicit next steps or call-to-action.',
  general_letter:
    'Structure: (1) Opening stating purpose and key identifiers; (2) Detailed, well-organized body paragraphs presenting all relevant facts, chronology, and context; (3) Clear conclusion stating requested action or outcome.',
  abstract:
    'Structure: Formal academic abstract covering Background/Problem, Objective, Methodology/Approach, Key Findings/Arguments, and Conclusion/Significance in cohesive, publication-grade prose.',
  sop:
    'Structure: Compelling Statement of Purpose organized into logical sections/paragraphs: (1) Motivation & intellectual hook; (2) Academic background, key projects/research, and skills; (3) Relevant professional/practical experience; (4) Alignment with the target program and institution; (5) Clear short- and long-term career goals.',
  summary:
    'Structure: Analytical summary using clear headings or well-structured paragraphs: (1) Overview & Scope; (2) Key Points, Evidence & Findings; (3) Conclusions & Takeaways.',
  meeting_minutes:
    'Structure: Formal Minutes of Meeting using heading + body blocks: (1) Meeting Details (date, attendees, chair); (2) Agenda Overview; (3) Key Discussions & Decisions; (4) Action Items with owners and deadlines.',
  poem:
    'Structure: Evocative title and crafted stanzas with deliberate line breaks, imagery, and rhythm matching the requested poetic form (haiku, sonnet, ghazal, or free verse).',
  short_story:
    'Structure: Complete narrative arc across well-paced paragraphs: Setting & Characters, Inciting Incident & Rising Action, Climax, and Resolution.',
  speech_toast:
    'Structure: (1) Warm greeting to the audience/honoree and engaging opening hook; (2) Meaningful, well-paced stories or thematic reflections; (3) Memorable closing wish or toast.',
  greeting:
    'Structure: (1) Warm occasion greeting or invitation announcement; (2) Key event/personal details (date, time, venue, message); (3) Heartfelt closing wishes and sender name.',
};

function buildLayoutSpecification(layout: string): string {
  if (layout === 'email') {
    return `Layout 'email' (strict block standards; omit postal address headers):
- subject: Specific, scannable one-line subject summarizing purpose and key reference/role (do NOT include a leading "Subject:" prefix).
- salutation: Address the recipient directly by name/title when known from facts, recipient details, or attachments (e.g., "Dear Dr. Verma," or "Dear Priya Sharma,"); if no person is named, address the specific role/team (e.g., "Dear Hiring Manager," or "Dear Admissions Committee,").
- body: Multiple well-structured, in-depth paragraphs (opening purpose, thorough elaboration of all relevant facts/dates/references/qualifications, and clear next steps/call-to-action).
- closing: Professional sign-off (e.g., "Sincerely," or "Best regards,") followed on a new line by the Sender's Full Name, and below the name ONLY contextually relevant signature details (such as designation/role and organization/institution for professional or academic emails, or phone number when a callback is helpful). Never leave just the sign-off without the sender's name, never include the sender's own email address in an email signature (the email "From:" header already provides it, unless an alternate reply email is explicitly requested), and omit postal/residential address unless the matter physically requires it (e.g., delivery/utility location). For warm/personal notes (e.g., thank-you), sign-off + name alone is best.`;
  }

  if (layout === 'letter') {
    return `Layout 'letter' (strict block standards):
- sender: Sender's Full Name on the first line, followed on separate lines ONLY by grounded details appropriate to this letter's purpose (e.g., relevant designation/organization/ID, residential/office address for formal postal or official correspondence, and phone/email if a reply channel is needed). Omit profile fields that are irrelevant to the letter's context.
- date: Properly formatted date (use Default Date unless user specifies another date).
- recipient: Formal addressee block starting with "To," (or target-language equivalent), followed on separate lines by: (a) Recipient Person's Name and/or Official Designation/Title when known, (b) Department/Division (if known), (c) Organization/Office Name, and (d) Office Location/Address (only if verified/stated).
- subject: Concise, formal one-line subject summarizing the exact purpose and primary reference/ID (do NOT include a leading "Subject:" prefix).
- salutation: Formal salutation addressed to the recipient by name/title when known (e.g., "Dear Mr./Ms. <Name>," or "Respected <Name/Designation>,"), or "Respected Sir/Madam," when unnamed.
- body: Multiple in-depth, logically ordered paragraphs (or heading + body sections for complex matters) covering: opening purpose with key identifiers, thorough chronological facts/evidence, and specific action/resolution requested.
- closing: Formal sign-off (e.g., "Yours faithfully," or "Yours sincerely,") followed on a new line by the Sender's Full Name, and at most a relevant designation/title or ID if appropriate. Never leave just "Yours faithfully," without the sender's name below it, and do NOT repeat the postal address, phone number, or email address in 'closing' when they are already present in the top 'sender' block.
- enclosures: Include only when documents are attached or explicitly referenced as enclosed; list each enclosed document clearly on numbered lines (do NOT include a leading "Enclosures:" prefix).`;
  }

  if (layout === 'verse') {
    return `Layout 'verse' (strict block standards):
- title: Evocative title matching the theme and tone.
- stanza: Well-crafted stanza blocks preserving intentional line breaks (\\n) and meter/form.
- closing: Optional poet/sender attribution (name only) if specified; never include email, phone, or postal address.`;
  }

  return `Layout 'prose' (strict block standards):
- title: Clear, formal, descriptive title appropriate to the document type.
- heading & body: Organize into thorough, well-structured sections using heading and body blocks (or multi-paragraph body blocks for continuous prose/essays/stories), covering all relevant facts and context in depth without filler.
- closing: Include a closing sign-off with sender/speaker name only when appropriate to the genre (e.g., speeches or greetings); never append personal contact details (email, phone, postal address) in prose documents.`;
}

export function buildDraftPrompt(options: {
  caseState: CaseState;
  letterLang: string;
  tone: ToneChoice;
  params: Record<string, string | number | boolean>;
  today: string;
  mode?: 'rewrite';
  instruction?: string;
  toneChange?: ToneChoice;
  currentDraft?: Draft;
  docsContext?: string;
  senderProfile?: Partial<UserProfileContract>;
}): { systemPrompt: string; userPrompt: string } {
  const {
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
  } = options;

  const docDef = getDocType(caseState.docType);
  const layout = caseState.customDef?.layout || docDef?.layout || 'letter';
  const skeleton = caseState.customDef?.skeleton || docDef?.skeleton || ['body'];

  const targetLangDef = getLanguage(letterLang);
  const targetLangLabel = targetLangDef
    ? `${targetLangDef.label} (${targetLangDef.nativeLabel})`
    : letterLang;
  const targetLangScript = targetLangDef?.script || 'Latin';

  const inputLangDef = getLanguage(caseState.inputLang);
  const inputLangLabel = inputLangDef
    ? `${inputLangDef.label} (${inputLangDef.nativeLabel})`
    : caseState.inputLang;

  const toneInstruction = buildToneInstruction({
    tone: toneChange || tone,
    docTypeId: caseState.docType,
    documentLang: letterLang,
  });

  const layoutRule = buildLayoutSpecification(layout);
  const typeStandard = DOC_TYPE_STANDARDS[caseState.docType];

  const systemPrompt = `You are Munshi's Drafting Engine.

TARGET LANGUAGE: ${targetLangLabel} ("${letterLang}", ${targetLangScript} script).
Write EVERY block strictly in ${targetLangLabel} using ${targetLangScript} script, translating meaning from ${inputLangLabel} or source notes while keeping numbers, dates, IDs, and amounts exact.

CONFIGURATION:
- Type: "${caseState.docType}" | Layout: "${layout}" | Roles order: [${skeleton.join(', ')}] | Default Date (use unless user specifies another date): "${today}"
- ${layoutRule}${typeStandard ? `\n- ${typeStandard}` : ''}
${toneInstruction}

RULES:
1. Document Voice (Never Echo Commands): Write strictly in the document's own finished, natural voice (e.g., first-person applicant/sender for letters/applications). Treat briefs, transcripts, and edit instructions strictly as directions ABOUT what to write or change—NEVER copy or paraphrase meta-commands (such as "should be updated to", "update X to Y", "change the date", "put X in enclosures", "write that...") into the prose. Integrate details organically into the right block (e.g., 'date', 'sender', 'recipient', 'subject', 'body', 'closing', 'enclosures').
2. Completeness, Depth & Precision: Populate EVERY applicable block in depth and to the highest professional standard. Include ALL relevant established facts (recipient name/"to whom", sender name & signature details below the closing, dates, reference/account/invoice numbers, amounts, and key grounds) in their proper blocks—never omit them. Conversely, keep every block clean and purposeful: do NOT dump superfluous, off-topic, or unnecessary details into a block where they do not belong.
3. Grounding & Selective Sender Profile Use: Rely only on established facts, source inputs, edit instructions, and verified contacts. Never invent phone numbers, emails, IDs, dates, or amounts. Treat the Sender Profile strictly as a pool of available facts—never dump every profile field into every document; include ONLY the profile fields that are genuinely relevant, non-redundant, and standard for the document's medium and type (e.g., omit the sender's email address in an email signature, omit postal addresses in emails/prose/creative pieces, and avoid duplicating header contact info in a formal letter's closing).
4. Recipient & Enclosures: Format recipient using only verified or explicitly stated person name, designation, organization, department, location, and contact details. Never copy or infer the recipient's city or address from the sender's residential address; omit unknown location lines. Include an 'enclosures' block only when documents are attached or explicitly referenced as enclosed.
5. Return ONLY valid JSON: { "blocks": [{ "role": string, "text": string, "evidenceSnippet"?: string }] }`;

  const isTargetedEdit = Boolean(instruction && currentDraft && mode !== 'rewrite');
  const isToneOnlyEdit = Boolean(toneChange && currentDraft && mode !== 'rewrite');
  const targetRoles = isToneOnlyEdit
    ? (['body', 'stanza'] as const)
    : isTargetedEdit && instruction
      ? inferTargetRolesFromInstruction(instruction)
      : [];
  const hasScopedTargets =
    Boolean(currentDraft) &&
    targetRoles.length > 0 &&
    currentDraft!.blocks.some((b) => !b.locked && (targetRoles as readonly string[]).includes(b.role));

  const userParts: string[] = [];

  if (instruction && currentDraft) {
    userParts.push(
      hasScopedTargets
        ? `TASK: APPLY THE EDIT INSTRUCTION BELOW TO THE TARGETED BLOCK(S) IN ${targetLangLabel.toUpperCase()}.
- Target roles to update: [${targetRoles.join(', ')}].
- Return ONLY the modified block(s) in JSON { "blocks": [...] } using natural first-person prose; unaffected and locked blocks are preserved automatically.`
        : `TASK: APPLY THE EDIT INSTRUCTION BELOW TO THE CURRENT DRAFT IN ${targetLangLabel.toUpperCase()}.
- Edit only the blocks relevant to the instruction (e.g., update the 'date' block if a date is given, update 'sender'/'enclosures' directly, or rewrite affected sentences in 'body' in natural first-person prose).
- Preserve all locked blocks verbatim and keep unaffected blocks intact.`,
    );
    userParts.push(`USER EDIT INSTRUCTION (direction to follow, NOT prose to copy): "${instruction}"`);
    userParts.push(
      hasScopedTargets
        ? `TARGET BLOCKS TO EDIT (Target Language: ${targetLangLabel}):`
        : `CURRENT DRAFT TO EDIT (Target Language: ${targetLangLabel}):`,
    );
    const blocksToSend = hasScopedTargets
      ? currentDraft.blocks.filter((b) => !b.locked && (targetRoles as readonly string[]).includes(b.role))
      : currentDraft.blocks;
    blocksToSend.forEach((b) => {
      userParts.push(`- Role: ${b.role} (Locked: ${b.locked || false})\n  Text: "${b.text}"`);
    });
    if (hasScopedTargets) {
      const intactRoles = currentDraft.blocks
        .filter((b) => b.locked || !(targetRoles as readonly string[]).includes(b.role))
        .map((b) => b.role);
      if (intactRoles.length > 0) {
        userParts.push(`UNAFFECTED ROLES (preserved verbatim, do not return): [${intactRoles.join(', ')}]`);
      }
    }
  } else if (toneChange && currentDraft) {
    userParts.push(
      `TASK: REGENERATE BODY/STANZA BLOCKS ONLY IN THE NEW TONE IN ${targetLangLabel.toUpperCase()}. Return ONLY the updated body/stanza blocks in JSON { "blocks": [...] }; non-body blocks are preserved automatically.`,
    );
    userParts.push(`BODY BLOCKS TO RETONE:`);
    currentDraft.blocks
      .filter((b) => !b.locked && (b.role === 'body' || b.role === 'stanza'))
      .forEach((b) => {
        userParts.push(`- Role: ${b.role}\n  Text: "${b.text}"`);
      });
  } else {
    userParts.push(
      mode === 'rewrite'
        ? `TASK: REWRITE DRAFT ENTIRELY IN ${targetLangLabel.toUpperCase()} ("${letterLang}") FROM FACTS.`
        : `TASK: DRAFT NEW DOCUMENT ENTIRELY IN ${targetLangLabel.toUpperCase()} ("${letterLang}") FROM FACTS AND EVIDENCE.`,
    );
  }

  // Supply facts
  userParts.push(`ESTABLISHED FACTS (Translate meaning accurately into ${targetLangLabel}):`);
  if (caseState.facts.length === 0) {
    userParts.push(`(No structured facts extracted. Use user speech/brief.)`);
  } else {
    caseState.facts.forEach((f) => {
      userParts.push(`- ${f.label} (${f.key}): "${f.value}" (Status: ${f.status})`);
    });
  }

  // Supply user inputs / parameters
  if (Object.keys(params).length > 0) {
    userParts.push(`TYPE PARAMETERS:\n${JSON.stringify(params, null, 2)}`);
  }

  // Supply recipient and verified contacts
  if (caseState.recipientHint || (caseState.contacts && caseState.contacts.length > 0)) {
    const recipientDetails: string[] = ['RECIPIENT & VERIFIED CONTACT DETAILS:'];
    if (caseState.recipientHint) {
      if (caseState.recipientHint.name) recipientDetails.push(`- Recipient Person Name: "${caseState.recipientHint.name}"`);
      if (caseState.recipientHint.designation) recipientDetails.push(`- Recipient Designation / Title: "${caseState.recipientHint.designation}"`);
      recipientDetails.push(`- Official Organization / Office: "${caseState.recipientHint.org}"`);
      if (caseState.recipientHint.dept) recipientDetails.push(`- Department: "${caseState.recipientHint.dept}"`);
      if (caseState.recipientHint.location) recipientDetails.push(`- Location: "${caseState.recipientHint.location}"`);
    }
    if (caseState.contacts && caseState.contacts.length > 0) {
      recipientDetails.push(`- Verified Official Contacts:`);
      caseState.contacts.forEach((c) => {
        recipientDetails.push(`  * ${c.label}: ${c.email} (${c.trust})`);
      });
    }
    userParts.push(recipientDetails.join('\n'));
  }

  // Supply speech / document excerpts on initial/full rewrite (or when no structured facts exist)
  if (!(instruction && currentDraft && caseState.facts.length > 0)) {
    const segTextJoined = caseState.segments.map((s) => s.text.trim()).filter(Boolean).join('\n');
    const briefTrimmed = (caseState.customBrief || '').trim();
    const dedupedSpeech =
      segTextJoined && briefTrimmed && segTextJoined === briefTrimmed ? '' : segTextJoined;

    if (dedupedSpeech) {
      userParts.push(`USER SPEECH TRANSCRIPTS (Spoken in ${inputLangLabel}):\n"${dedupedSpeech}"`);
    }

    if (briefTrimmed) {
      userParts.push(`USER BRIEF: "${briefTrimmed}"`);
    }
  }

  const needsSenderProfile =
    !hasScopedTargets && !isToneOnlyEdit
      ? true
      : (targetRoles as readonly string[]).some((r) => r === 'sender' || r === 'closing');

  if (senderProfile && needsSenderProfile) {
    const profileLines = Object.entries(senderProfile)
      .filter(([, val]) => typeof val === 'string' && val.trim().length > 0)
      .map(([k, val]) => `- ${k}: ${String(val).trim()}`);
    if (profileLines.length > 0) {
      userParts.push(
        `SENDER PROFILE (Available pool of sender details when writing for self and no other sender is specified; select ONLY the fields relevant and non-redundant for this document type and medium—never dump every field):\n${profileLines.join('\n')}`,
      );
    }
  }

  const maxUserTokens = Math.max(
    2_000,
    getModelContextWindow(getActiveAiConfig().llm.model) - 4_096 - 1_500 - estimateTokens(systemPrompt),
  );

  // Supply attached documents manifest (for enclosures) + budgeted attachment context
  const includeDocsForThisCall =
    !isToneOnlyEdit && (!isTargetedEdit || shouldIncludeAttachmentsForEdit(instruction));

  if (caseState.docs && caseState.docs.length > 0 && includeDocsForThisCall) {
    const docList = caseState.docs
      .map((d) => `- ${d.name} (${d.pages} ${d.pages === 1 ? 'page' : 'pages'})`)
      .join('\n');
    userParts.push(
      `ATTACHED DOCUMENTS (List relevant attached items naturally in an 'enclosures' block in ${targetLangLabel} when appropriate):\n${docList}`,
    );

    const baseTokens = estimateTokens(userParts.join('\n\n'));
    const attachmentBudget = Math.max(400, maxUserTokens - baseTokens - 300);
    const resolvedDocsContext =
      docsContext !== undefined
        ? fitTextToTokenBudget(docsContext, attachmentBudget)
        : buildBudgetedDocumentContext({
            queryText: [
              instruction || '',
              caseState.customBrief || '',
              ...caseState.segments.map((s) => s.text),
            ]
              .filter(Boolean)
              .join(' '),
            docs: caseState.docs,
            tokenBudget: attachmentBudget,
          }).formattedContext;

    if (resolvedDocsContext) {
      userParts.push(`ATTACHMENT CONTEXT:\n${resolvedDocsContext}`);
    }
  }

  userParts.push(
    instruction && currentDraft
      ? `Apply the edit instruction cleanly to the draft blocks in ${targetLangLabel} using natural finished document prose (never echoing command phrasing) and return JSON.`
      : `Generate the complete draft blocks in ${targetLangLabel} now and return JSON.`,
  );

  return {
    systemPrompt,
    userPrompt: fitTextToTokenBudget(userParts.join('\n\n'), maxUserTokens),
  };
}
