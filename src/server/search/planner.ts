/**
 * Universal Web Search & Entity Resolution Planner.
 * Dynamically plans factual web search queries to ground user input, verify real-world
 * events, and resolve official authorities and contacts without hardcoding.
 */
import { callLlm } from '../providers/llm';
import { getDocType } from '@/config/doctypes';
import { z } from 'zod';

export const WebSearchPlanSchema = z.preprocess(
  (val) => {
    if (!val || typeof val !== 'object') return val;
    const obj = { ...(val as Record<string, unknown>) };
    if (typeof obj.needsSearch === 'string') {
      obj.needsSearch = obj.needsSearch.toLowerCase() === 'true';
    }
    if (typeof obj.queries === 'string') {
      obj.queries = obj.queries.trim() ? [obj.queries.trim()] : [];
    } else if (!Array.isArray(obj.queries)) {
      obj.queries = [];
    } else {
      obj.queries = obj.queries.map(String).map((q) => q.trim()).filter(Boolean);
    }
    if (typeof obj.targetEntity !== 'string' || !obj.targetEntity.trim()) {
      delete obj.targetEntity;
    } else {
      obj.targetEntity = obj.targetEntity.trim();
    }
    return obj;
  },
  z.object({
    needsSearch: z.boolean(),
    queries: z.array(z.string()).default([]),
    targetEntity: z.string().optional(),
  }),
);

export type WebSearchPlan = z.infer<typeof WebSearchPlanSchema>;

const SYSTEM_PROMPT = `You are Munshi's Search & Entity Resolution Planner. Decide whether real-world internet search is needed for the user's request.

Search IS helpful (needsSearch=true) when the request:
1. Names an organization, institution, business, authority, department, or public office whose CURRENT official head/authority, email, portal, address, or jurisdiction may help ground the document and avoid unnecessary follow-up questions.
2. References verifiable real-world public events, policies, schemes, academic calendars, or regulations that benefit from factual grounding.
3. Uses a colloquial or ambiguous office title that should be resolved to its accurate, up-to-date official designation.

FRESHNESS & MULTILINGUAL RULES:
- Always target the CURRENT / LATEST holder of any office, role, or leadership position (include terms like "current", "official", or the current year when resolving an authority, HOD, head, or policy so stale cached results are avoided).
- If the user input is in a non-English language, formulate search queries in English (or the entity's official web language) when searching for institutions, authorities, or policies so official directories are found.
- Set needsSearch=false and queries=[] for creative writing, personal notes, or requests with no external entity or public fact to verify.
- Strip conversational request framing into 1-3 concise, high-signal factual search queries.
Return ONLY valid JSON: { "needsSearch": boolean, "queries": string[], "targetEntity"?: string }`;

const MISSING_FACT_PROMPT = `You are Munshi's Public Fact Resolution Planner.
Given a list of missing follow-up questions and entity context, decide if ANY of those questions ask for public, institutional, or verifiable web facts (such as the current HOD/head/officer's name, official designation, department email, office address, or public policy/calendar) rather than private personal user details (such as the user's roll number, personal dates, or personal reason).

If at least one question can be answered from public web sources:
- Set needsSearch=true and provide 1-2 concise English (or official directory language) search queries targeting the CURRENT/LATEST official source.
If ALL questions are private/personal to the user:
- Set needsSearch=false and queries=[].
Return ONLY valid JSON: { "needsSearch": boolean, "queries": string[], "targetEntity"?: string }`;

/**
 * Dynamically plans web search queries from user input or recipient hints.
 */
export async function planWebSearch(
  input: string,
  context?: {
    docTypeId?: string;
    isRecipientLookup?: boolean;
    isMissingFactResolution?: boolean;
  },
): Promise<WebSearchPlan> {
  const { isEnvConfigured } = await import('../env');
  const cleanInput = input.trim();
  if (!cleanInput || !isEnvConfigured('SEARCH_API_KEY')) {
    return { needsSearch: false, queries: [] };
  }

  // Creative non-recipient types never require web lookup
  if (!context?.isRecipientLookup && context?.docTypeId) {
    const docDef = getDocType(context.docTypeId);
    if (docDef && docDef.grounding === 'creative' && !docDef.hasRecipient) {
      return { needsSearch: false, queries: [] };
    }
  }

  const today = new Date().toISOString().split('T')[0];

  try {
    const plan = await callLlm<WebSearchPlan>({
      messages: [
        {
          role: 'system',
          content: context?.isMissingFactResolution ? MISSING_FACT_PROMPT : SYSTEM_PROMPT,
        },
        {
          role: 'user',
          content: context?.isRecipientLookup
            ? `Current Date: ${today}\nRecipient Target: "${cleanInput}"`
            : context?.isMissingFactResolution
              ? `Current Date: ${today}\n${cleanInput}`
              : `Current Date: ${today}\nUser Input: "${cleanInput}"\nWriting Type: "${context?.docTypeId || 'auto'}"`,
        },
      ],
      schema: WebSearchPlanSchema,
      temperature: 0.1,
    });

    if (plan) {
      const queries = Array.isArray(plan.queries) ? plan.queries.slice(0, 3) : [];
      return {
        needsSearch: Boolean(plan.needsSearch) && queries.length > 0,
        queries,
        targetEntity: plan.targetEntity?.trim() || undefined,
      };
    }
  } catch (err) {
    console.warn('Dynamic web search planning fallback due to error:', err);
  }

  // Minimal fallback heuristic only when LLM planner fails
  const stripped = cleanInput
    .replace(/^(?:write\s+(?:a\s+letter\s+)?to|letter\s+to|complaint\s+to|draft\s+an?\s+(?:email|letter)\s+to|send\s+to|contact)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);

  if (context?.isRecipientLookup && stripped) {
    return {
      needsSearch: true,
      queries: [
        `${stripped} official contact email address`,
        `${stripped} official portal`,
      ],
      targetEntity: stripped,
    };
  }

  if (!context?.isMissingFactResolution && stripped.length >= 12) {
    return {
      needsSearch: true,
      queries: [stripped],
    };
  }

  return { needsSearch: false, queries: [] };
}
