/**
 * Multi-provider Document OCR / Vision router.
 * Supports Sarvam Document AI, Google Gemini multimodal (PDF & images), and OpenAI Vision.
 */
import { PROVIDERS } from '@/config/providers';

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}
import { AppError } from '../errors';
import { extractContactsFromText } from '../extract';
import { sanitizeOcrMarkdown } from '../text-budget';
import {
  createVisionJobState,
  getVisionJob,
  inspectPdfBeforeUpload,
  startVisionJob as sarvamStartVisionJob,
  validateFileMagic,
  type AllowedFileType,
} from '../sarvam/vision';
import { getActiveAiConfig } from './resolve';

export { getVisionJob, inspectPdfBeforeUpload, validateFileMagic };

const OCR_EXTRACTION_PROMPT =
  'Extract all text, numbers, dates, amounts, IDs, addresses, and tables from this document verbatim into clean Markdown. Preserve every identifier, invoice/account/reference number, email, and phone number accurately. Do NOT describe logos, icons, or visual styling.';

function mimeForFileType(fileType: AllowedFileType): string {
  switch (fileType) {
    case 'pdf':
      return 'application/pdf';
    case 'png':
      return 'image/png';
    case 'webp':
      return 'image/webp';
    case 'jpeg':
    default:
      return 'image/jpeg';
  }
}

async function extractWithGemini(params: {
  fileBuffer: Uint8Array;
  mime: string;
  model: string;
  apiKey: string;
}): Promise<string> {
  const baseUrl = (
    process.env.GEMINI_API_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta'
  ).replace(/\/+$/, '');
  const endpoint = `${baseUrl}/models/${encodeURIComponent(params.model)}:generateContent?key=${encodeURIComponent(params.apiKey)}`;
  const base64Data = bytesToBase64(params.fileBuffer);

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: OCR_EXTRACTION_PROMPT },
            { inline_data: { mime_type: params.mime, data: base64Data } },
          ],
        },
      ],
      generationConfig: { temperature: 0 },
    }),
  });

  if (!res.ok) {
    let msg = `Gemini Vision returned HTTP ${res.status}`;
    try {
      const errJson = (await res.json()) as { error?: { message?: string } };
      if (errJson?.error?.message) msg = errJson.error.message;
    } catch {
      // Ignore
    }
    throw new AppError(res.status === 401 || res.status === 403 ? 'ACCESS_DENIED' : 'UPSTREAM_ERROR', msg);
  }

  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text =
    data.candidates?.[0]?.content?.parts
      ?.map((p) => p.text || '')
      .join('\n')
      .trim() || '';

  if (!text) {
    throw new AppError('UPSTREAM_ERROR', 'Gemini Vision returned empty extracted text.');
  }
  return sanitizeOcrMarkdown(text);
}

async function extractWithOpenAi(params: {
  fileBuffer: Uint8Array;
  fileName: string;
  mime: string;
  model: string;
  apiKey: string;
}): Promise<string> {
  const baseUrl = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const base64Data = bytesToBase64(params.fileBuffer);
  const dataUrl = `data:${params.mime};base64,${base64Data}`;

  if (params.mime === 'application/pdf') {
    const res = await fetch(`${baseUrl}/responses`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify({
        model: params.model,
        input: [
          {
            role: 'user',
            content: [
              { type: 'input_file', filename: params.fileName, file_data: dataUrl },
              { type: 'input_text', text: OCR_EXTRACTION_PROMPT },
            ],
          },
        ],
      }),
    });

    if (!res.ok) {
      let msg = `OpenAI Vision returned HTTP ${res.status}`;
      try {
        const errJson = (await res.json()) as { error?: { message?: string } };
        if (errJson?.error?.message) msg = errJson.error.message;
      } catch {
        // Ignore
      }
      throw new AppError(res.status === 401 || res.status === 403 ? 'ACCESS_DENIED' : 'UPSTREAM_ERROR', msg);
    }

    const data = (await res.json()) as {
      output_text?: string;
      output?: Array<{ content?: Array<{ text?: string }> }>;
    };
    const text =
      data.output_text ||
      data.output
        ?.flatMap((o) => o.content || [])
        .map((c) => c.text || '')
        .join('\n')
        .trim() ||
      '';

    if (!text) {
      throw new AppError('UPSTREAM_ERROR', 'OpenAI Vision returned empty extracted text.');
    }
    return sanitizeOcrMarkdown(text);
  }

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.apiKey}`,
    },
    body: JSON.stringify({
      model: params.model,
      temperature: 0,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: OCR_EXTRACTION_PROMPT },
            { type: 'image_url', image_url: { url: dataUrl } },
          ],
        },
      ],
    }),
  });

  if (!res.ok) {
    let msg = `OpenAI Vision returned HTTP ${res.status}`;
    try {
      const errJson = (await res.json()) as { error?: { message?: string } };
      if (errJson?.error?.message) msg = errJson.error.message;
    } catch {
      // Ignore
    }
    throw new AppError(res.status === 401 || res.status === 403 ? 'ACCESS_DENIED' : 'UPSTREAM_ERROR', msg);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = data.choices?.[0]?.message?.content?.trim() || '';
  if (!text) {
    throw new AppError('UPSTREAM_ERROR', 'OpenAI Vision returned empty extracted text.');
  }
  return sanitizeOcrMarkdown(text);
}

export async function startVisionJob(
  fileBuffer: Uint8Array,
  fileName: string,
  knownPages?: number,
): Promise<{ jobId: string }> {
  const active = getActiveAiConfig().vision;

  if (active.provider === 'sarvam') {
    return sarvamStartVisionJob(fileBuffer, fileName, knownPages, active.apiKey);
  }

  const providerLabel = PROVIDERS[active.provider].label;
  if (!active.apiKey) {
    throw new AppError(
      'INTERNAL',
      `API key for ${providerLabel} is not configured. Add your ${providerLabel} API key in Settings or switch Vision provider.`,
    );
  }

  const fileType = validateFileMagic(fileBuffer);
  const preflightPages =
    knownPages ?? (fileType === 'pdf' ? inspectPdfBeforeUpload(fileBuffer) : 1);
  const mime = mimeForFileType(fileType);

  const jobState = createVisionJobState(preflightPages);
  const { jobId } = jobState;
  const apiKey = active.apiKey;
  const model = active.model;
  const provider = active.provider;

  (async () => {
    try {
      jobState.progress = 35;
      const markdown =
        provider === 'gemini'
          ? await extractWithGemini({ fileBuffer, mime, model, apiKey })
          : await extractWithOpenAi({ fileBuffer, fileName, mime, model, apiKey });

      jobState.progress = 85;
      const { contacts } = extractContactsFromText(markdown, jobId);

      jobState.state = 'done';
      jobState.progress = 100;
      jobState.pages = preflightPages;
      jobState.markdown = markdown;
      jobState.contacts = contacts;
      jobState.fields = [];
    } catch (err: unknown) {
      jobState.state = 'failed';
      jobState.error = err instanceof Error ? err.message : String(err);
    }
  })();

  return { jobId };
}
