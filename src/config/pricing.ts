/**
 * Credit pricing, daily allowance, and modular AI provider metadata.
 * Shared between server enforcement and client Credits/Settings UI.
 */

export const DAILY_CREDIT_ALLOWANCE = 30;

export type CreditOperation =
  | 'understand'
  | 'draft'
  | 'command'
  | 'translate'
  | 'stt'
  | 'tts'
  | 'vision'
  | 'recipient';

export interface CreditOperationPricing {
  operation: CreditOperation;
  cost: number;
  label: string;
  description: string;
  unit: string;
}

export const CREDIT_PRICING: Record<CreditOperation, CreditOperationPricing> = {
  understand: {
    operation: 'understand',
    cost: 3,
    label: 'Pre-draft Analysis',
    description: 'Extracts facts, verifies evidence, and prepares clarifying questions.',
    unit: 'per request',
  },
  draft: {
    operation: 'draft',
    cost: 5,
    label: 'Document Generation',
    description: 'Generates or rewrites a complete structured document.',
    unit: 'per draft',
  },
  command: {
    operation: 'command',
    cost: 2,
    label: 'AI Edit / Command',
    description: 'Applies targeted edits, tone shifts, or follow-up instructions.',
    unit: 'per edit',
  },
  translate: {
    operation: 'translate',
    cost: 2,
    label: 'Document Translation',
    description: 'Translates your draft across Indian languages and English.',
    unit: 'per draft',
  },
  stt: {
    operation: 'stt',
    cost: 2,
    label: 'Voice Dictation (STT)',
    description: 'Transcribes spoken audio into timestamped text segments.',
    unit: 'per recording',
  },
  tts: {
    operation: 'tts',
    cost: 1,
    label: 'Read Aloud (TTS)',
    description: 'Synthesizes natural speech audio for your document.',
    unit: 'per playback',
  },
  vision: {
    operation: 'vision',
    cost: 2,
    label: 'Document OCR (Vision)',
    description: 'Extracts text and fields from uploaded PDFs and images.',
    unit: 'per page',
  },
  recipient: {
    operation: 'recipient',
    cost: 1,
    label: 'Recipient Lookup',
    description: 'Finds official recipient addresses and contact details.',
    unit: 'per search',
  },
};

export function getCreditCost(operation: CreditOperation, units = 1): number {
  const safeUnits = Math.max(0, Math.floor(units));
  return CREDIT_PRICING[operation].cost * safeUnits;
}

/**
 * Typical minimal workflow (1 understand + 1 draft = 8 credits),
 * rich workflow (1 stt + 1 page vision + 1 understand + 1 draft + 1 command = 14 credits).
 */
export const TYPICAL_MINIMAL_DOC_COST = CREDIT_PRICING.understand.cost + CREDIT_PRICING.draft.cost;
export const TYPICAL_RICH_DOC_COST =
  CREDIT_PRICING.stt.cost +
  CREDIT_PRICING.vision.cost +
  CREDIT_PRICING.understand.cost +
  CREDIT_PRICING.draft.cost +
  CREDIT_PRICING.command.cost;

export type AiProviderId = 'sarvam' | 'openai' | 'gemini';

export interface AiProviderInfo {
  id: AiProviderId;
  name: string;
  description: string;
  defaultModel: string;
  suggestedModels: string[];
  keyPlaceholder: string;
  supportsCustomBaseUrl: boolean;
  baseUrlPlaceholder?: string;
  capabilities: {
    llm: boolean;
    translate: boolean;
    stt: boolean;
    tts: boolean;
    vision: boolean;
  };
}

export const AI_PROVIDERS: Record<AiProviderId, AiProviderInfo> = {
  sarvam: {
    id: 'sarvam',
    name: 'Sarvam AI',
    description: 'Full native support for Indian languages, Document Vision OCR, STT, TTS, and LLM.',
    defaultModel: 'sarvam-105b-conversations',
    suggestedModels: ['sarvam-105b-conversations', 'sarvam-105b', 'sarvam-m'],
    keyPlaceholder: 'sk_...',
    supportsCustomBaseUrl: false,
    capabilities: {
      llm: true,
      translate: true,
      stt: true,
      tts: true,
      vision: true,
    },
  },
  openai: {
    id: 'openai',
    name: 'OpenAI / Compatible',
    description: 'Works with OpenAI, Groq, OpenRouter, Together, or any OpenAI-compatible API.',
    defaultModel: 'gpt-4o-mini',
    suggestedModels: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'],
    keyPlaceholder: 'sk-...',
    supportsCustomBaseUrl: true,
    baseUrlPlaceholder: 'https://api.openai.com/v1',
    capabilities: {
      llm: true,
      translate: true,
      stt: true,
      tts: true,
      vision: false,
    },
  },
  gemini: {
    id: 'gemini',
    name: 'Google Gemini',
    description: 'Uses Google Gemini API directly with your own Gemini API key.',
    defaultModel: 'gemini-2.5-flash',
    suggestedModels: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    keyPlaceholder: 'AIza...',
    supportsCustomBaseUrl: false,
    capabilities: {
      llm: true,
      translate: true,
      stt: false,
      tts: false,
      vision: false,
    },
  },
};

export const AI_PROVIDER_LIST: AiProviderInfo[] = Object.values(AI_PROVIDERS);
