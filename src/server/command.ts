/**
 * Command intent classification prompt builder and router.
 * Parses user voice or typed utterances into structured intents.
 */
import { tones } from '@/config/tones';
import { docTypes } from '@/config/doctypes';
import { languages } from '@/config/languages';
import {
  type BlockRole,
  BlockRoleSchema,
  type CommandRequest,
  type CommandResult,
  ToneChoiceSchema,
  RecipientHintSchema,
} from '@/contracts';
import { callLlm } from './providers/llm';
import { z } from 'zod';

const CommandLlmOutputSchema = z.object({
  intent: z.enum([
    'EDIT',
    'TRANSLATE',
    'SET_TONE',
    'SET_DOCTYPE',
    'READ_ALOUD',
    'EXPORT',
    'SET_RECIPIENT',
    'SEND',
    'UNDO',
    'REDO',
    'UNKNOWN',
  ]),
  instruction: z.string().optional(),
  targetRoles: z.array(BlockRoleSchema).optional(),
  targetLang: z.string().optional(),
  tone: ToneChoiceSchema.optional(),
  docType: z.string().optional(),
  recipientHint: RecipientHintSchema.optional(),
});

type CommandLlmOutput = z.infer<typeof CommandLlmOutputSchema>;

/**
 * Resolves obvious, unambiguous commands deterministically without calling an LLM (0 tokens).
 */
export function tryDeterministicCommand(text: string): CommandResult | null {
  const normalized = text.trim().toLowerCase().replace(/[.!?]+$/, '');
  if (!normalized) return null;

  if (/^(undo|undo last change|revert)$/.test(normalized)) {
    return { intent: 'UNDO' };
  }
  if (/^(redo|redo last change)$/.test(normalized)) {
    return { intent: 'REDO' };
  }
  if (/^(read aloud|read this aloud|read it aloud|play audio|speak aloud)$/.test(normalized)) {
    return { intent: 'READ_ALOUD' };
  }
  if (/^(export pdf|download pdf|save as pdf|print pdf)$/.test(normalized)) {
    return { intent: 'EXPORT' };
  }
  if (/^(send email|send mail|open mail|send this)$/.test(normalized)) {
    return { intent: 'SEND' };
  }

  const translateMatch = normalized.match(/^(?:translate|convert)(?:\s+(?:this|draft|letter|email))?\s+(?:to|into)\s+([a-z\s-]+)$/);
  if (translateMatch) {
    const langQuery = translateMatch[1].trim();
    const matched = languages.find(
      (l) =>
        l.code.toLowerCase() === langQuery ||
        l.label.toLowerCase() === langQuery ||
        l.label.toLowerCase().startsWith(langQuery),
    );
    if (matched) {
      return { intent: 'TRANSLATE', targetLang: matched.code };
    }
  }

  return null;
}

/**
 * Infers which draft block roles an edit instruction targets so we only patch affected blocks.
 * Returns empty array if the edit is broad/global and may touch any block.
 */
export function inferTargetRolesFromInstruction(instruction: string): BlockRole[] {
  const lower = instruction.toLowerCase();
  if (/\b(entire|whole|all blocks|rewrite everything|from scratch)\b/.test(lower)) {
    return [];
  }

  const roles = new Set<BlockRole>();
  if (/\b(date|dated|tarikh)\b/.test(lower)) roles.add('date');
  if (/\b(subject|title)\b/.test(lower)) {
    roles.add('subject');
    roles.add('title');
  }
  if (/\b(salutation|dear|respected|greeting)\b/.test(lower)) roles.add('salutation');
  if (/\b(recipient|to whom|addressee|officer|manager|director|principal)\b/.test(lower)) {
    roles.add('recipient');
    roles.add('salutation');
  }
  if (/\b(sender|my name|my address|my phone|my email|signature|sign[- ]?off|closing|yours)\b/.test(lower)) {
    roles.add('sender');
    roles.add('closing');
  }
  if (/\b(enclosure|enclosures|attached|attachment)\b/.test(lower)) roles.add('enclosures');
  if (/\b(paragraph|body|stanza|reason|details|amount|account|reference|explain|mention|add|remove|fix|shorten|expand)\b/.test(lower)) {
    roles.add('body');
    roles.add('stanza');
  }

  if (roles.size === 0) {
    return ['body', 'stanza'];
  }
  return Array.from(roles);
}

export async function routeCommand(
  request: CommandRequest,
  options?: {
    signal?: AbortSignal;
  },
): Promise<CommandResult> {
  const { text, draft, case: caseState } = request;

  const deterministic = tryDeterministicCommand(text);
  if (deterministic) {
    return deterministic;
  }

  const toneCatalog = tones.map((t) => `${t.id} (${t.labelKey})`).join(', ');
  const docTypeCatalog = docTypes.map((d) => d.id).join(', ');
  const langCatalog = languages.map((l) => `${l.code} (${l.label})`).join(', ');

  const attachedDocNames = (caseState.docs || []).map((d) => d.name).filter(Boolean);
  const attachmentSummary =
    attachedDocNames.length > 0 ? `, attachments=[${attachedDocNames.join(', ')}]` : '';

  const systemPrompt = `You are Munshi's Command Router. Map the user's utterance to one structured JSON intent:
- EDIT: Revise wording, update fields (date, ID, sender, recipient, enclosures), or add/remove details; preserve ALL specifics from the utterance in "instruction" -> { "intent": "EDIT", "instruction": string }
- TRANSLATE: Translate draft to a language code -> { "intent": "TRANSLATE", "targetLang": string }
- SET_TONE: Adjust tone by catalog ID or custom description -> { "intent": "SET_TONE", "tone": { "id": string } | { "custom": string } }
- SET_DOCTYPE: Switch writing type -> { "intent": "SET_DOCTYPE", "docType": string }
- SET_RECIPIENT: Specify recipient name/designation/org/dept/location -> { "intent": "SET_RECIPIENT", "recipientHint": { "raw": string, "name"?: string, "designation"?: string, "org": string, "dept"?: string, "location"?: string } }
- READ_ALOUD: Play audio -> { "intent": "READ_ALOUD" }
- EXPORT: Download/export PDF -> { "intent": "EXPORT" }
- SEND: Open mail/send -> { "intent": "SEND" }
- UNDO / REDO -> { "intent": "UNDO" | "REDO" }
- UNKNOWN: Anything else -> { "intent": "UNKNOWN" }

Catalogs:
- Tones: ${toneCatalog}
- DocTypes: ${docTypeCatalog}
- Languages: ${langCatalog}
Context: lang=${draft.lang}, docType=${draft.docType}${attachmentSummary}
Return ONLY valid JSON matching the schema.`;

  try {
    const output = await callLlm<CommandLlmOutput>({
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: `Command: "${text}"` },
      ],
      schema: CommandLlmOutputSchema,
      temperature: 0.1,
      signal: options?.signal,
    });

    switch (output.intent) {
      case 'EDIT': {
        const finalInstruction = output.instruction || text;
        const targetRoles =
          output.targetRoles && output.targetRoles.length > 0
            ? output.targetRoles
            : inferTargetRolesFromInstruction(finalInstruction);
        return {
          intent: 'EDIT',
          instruction: finalInstruction,
          ...(targetRoles.length > 0 ? { targetRoles } : {}),
        };
      }
      case 'TRANSLATE':
        return {
          intent: 'TRANSLATE',
          targetLang: output.targetLang || draft.lang,
        };
      case 'SET_TONE':
        return {
          intent: 'SET_TONE',
          tone: output.tone || { id: 'formal' },
        };
      case 'SET_DOCTYPE':
        return {
          intent: 'SET_DOCTYPE',
          docType: output.docType || draft.docType,
        };
      case 'SET_RECIPIENT':
        return {
          intent: 'SET_RECIPIENT',
          hint: output.recipientHint || { raw: text, org: text },
        };
      case 'READ_ALOUD':
        return { intent: 'READ_ALOUD' };
      case 'EXPORT':
        return { intent: 'EXPORT' };
      case 'SEND':
        return { intent: 'SEND' };
      case 'UNDO':
        return { intent: 'UNDO' };
      case 'REDO':
        return { intent: 'REDO' };
      case 'UNKNOWN':
      default:
        return { intent: 'UNKNOWN' };
    }
  } catch {
    // Fall back to UNKNOWN so natural-language edits still pass through cleanly
    return { intent: 'UNKNOWN' };
  }
}
