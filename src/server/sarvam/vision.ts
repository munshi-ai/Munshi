/**
 * Document reading and Vision wrapper.
 * - Validates file types by magic bytes (PDF, PNG, JPG, WebP; blocks archives)
 * - Pre-flight PDF page count & encryption checks (max 10 pages before calling Sarvam)
 * - Runs Sarvam Vision / OCR
 * - Safely unpacks Sarvam's upstream markdown archive with strict ZIP bounds
 * - Extracts contacts and fields
 * - In-memory job state tracker for polling
 */
import { sarvamFetch } from './client';
import { extractContactsFromText } from '../extract';
import type { Contact, Fact } from '@/contracts';
import { AppError } from '../errors';
import { log } from '../logger';
import { sanitizeOcrMarkdown } from '../text-budget';
import { MAX_PDF_PAGES_PER_DOC } from '@/lib/document-validation';
import {
  inspectDocumentMagic,
  inspectPdfStructure,
  type ValidBinaryKind,
} from '@/lib/pdf-inspect';
import zlib from 'node:zlib';

export type AllowedFileType = ValidBinaryKind;

export const MAX_VISION_DOWNLOAD_BYTES = 25 * 1024 * 1024; // 25 MB
export const MAX_ZIP_ENTRIES = 64;
export const MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES = 1 * 1024 * 1024; // 1 MB
export const MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES = 4 * 1024 * 1024; // 4 MB
export const MAX_ZIP_COMPRESSION_RATIO = 100;

/**
 * Validates file magic bytes against supported binary signatures.
 * Explicitly rejects ZIP/archive headers even if renamed to .pdf or .jpg.
 */
export function validateFileMagic(buffer: Uint8Array): AllowedFileType {
  const result = inspectDocumentMagic(buffer);
  if (!result.valid) {
    throw new AppError('FILE_UNSUPPORTED', result.error);
  }
  return result.kind;
}

/**
 * Inspects compressed /ObjStm streams inside PDF 1.5+ files when plaintext dictionaries
 * did not expose the page tree, using strict memory/stream limits.
 */
function countPagesInCompressedObjectStreams(buffer: Uint8Array): number {
  const latin1 = new TextDecoder('latin1').decode(buffer);
  let maxPages = 0;
  let leafPages = 0;
  let inspectedStreams = 0;

  let cursor = 0;
  while (cursor < latin1.length && inspectedStreams < 32) {
    const streamIdx = latin1.indexOf('stream', cursor);
    if (streamIdx === -1) break;

    const dictWindow = latin1.slice(Math.max(0, streamIdx - 320), streamIdx);
    const endIdx = latin1.indexOf('endstream', streamIdx + 6);
    if (endIdx === -1) break;

    if (/\/ObjStm\b/.test(dictWindow) && /\/FlateDecode\b/.test(dictWindow)) {
      inspectedStreams++;
      let dataStart = streamIdx + 6;
      if (latin1[dataStart] === '\r' && latin1[dataStart + 1] === '\n') dataStart += 2;
      else if (latin1[dataStart] === '\n' || latin1[dataStart] === '\r') dataStart += 1;

      let dataEnd = endIdx;
      while (dataEnd > dataStart && (latin1[dataEnd - 1] === '\n' || latin1[dataEnd - 1] === '\r')) {
        dataEnd--;
      }

      if (dataEnd > dataStart && dataEnd - dataStart <= 512 * 1024) {
        try {
          const compressed = buffer.subarray(dataStart, dataEnd);
          const inflated = zlib.inflateSync(compressed, { maxOutputLength: 512 * 1024 });
          const text = new TextDecoder('latin1').decode(
            new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength),
          );

          const pagesRegex = /\/Type\s*\/Pages\b/g;
          let m: RegExpExecArray | null;
          while ((m = pagesRegex.exec(text)) !== null) {
            const snippet = text.slice(Math.max(0, m.index - 200), Math.min(text.length, m.index + 300));
            const cm = snippet.match(/\/Count\s+(\d+)\b/);
            if (cm) {
              const count = parseInt(cm[1], 10);
              if (Number.isFinite(count) && count > maxPages) maxPages = count;
            }
          }

          const leafMatches = text.match(/\/Type\s*\/Page(?![a-zA-Z0-9_])/g);
          if (leafMatches) leafPages += leafMatches.length;
        } catch {
          // Skip unreadable or non-deflate object stream
        }
      }
    }

    cursor = endIdx + 9;
  }

  return Math.max(maxPages, leafPages);
}

/**
 * Validates PDF page limits and encryption before submitting to Sarvam Doc AI.
 * Returns the validated page count (always >= 1).
 */
export function inspectPdfBeforeUpload(buffer: Uint8Array): number {
  const info = inspectPdfStructure(buffer);
  if (info.encrypted) {
    throw new AppError(
      'FILE_UNSUPPORTED',
      'Password-protected or encrypted PDFs are not supported. Please unlock the PDF before uploading.',
    );
  }

  let pageCount = info.pageCount;
  if ((pageCount === null || pageCount === 0) && info.hasObjectStreams) {
    const compressedCount = countPagesInCompressedObjectStreams(buffer);
    if (compressedCount > 0) pageCount = compressedCount;
  }

  if (pageCount !== null && pageCount > MAX_PDF_PAGES_PER_DOC) {
    throw new AppError(
      'FILE_UNSUPPORTED',
      `Document has ${pageCount} pages, exceeding the maximum ${MAX_PDF_PAGES_PER_DOC}-page limit per PDF.`,
    );
  }

  return pageCount && pageCount > 0 ? pageCount : 1;
}

export interface VisionJobState {
  jobId: string;
  state: 'processing' | 'done' | 'failed';
  progress?: number;
  pages?: number;
  markdown?: string;
  fields?: Fact[];
  contacts?: Contact[];
  error?: string;
  createdAt: number;
}

// In-memory job cache with 15-minute TTL
const jobs = new Map<string, VisionJobState>();

export function getVisionJob(jobId: string): VisionJobState | undefined {
  return jobs.get(jobId);
}

function findLastBytes(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = haystack.length - needle.length; i >= 0; i--) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

/**
 * Reads an HTTP response body while enforcing a hard byte ceiling.
 */
async function readResponseBytesBounded(
  res: Response,
  maxBytes: number = MAX_VISION_DOWNLOAD_BYTES,
): Promise<Uint8Array> {
  const declaredLen = res.headers.get('content-length');
  if (declaredLen) {
    const parsed = parseInt(declaredLen, 10);
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      throw new AppError(
        'UPSTREAM_ERROR',
        `Document parser response exceeded ${Math.round(maxBytes / (1024 * 1024))} MB safety limit.`,
      );
    }
  }

  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new AppError('UPSTREAM_ERROR', 'Document parser response exceeded maximum size.');
    }
    return buf;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new AppError(
          'UPSTREAM_ERROR',
          `Document parser download exceeded ${Math.round(maxBytes / (1024 * 1024))} MB limit.`,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    combined.set(c, offset);
    offset += c.byteLength;
  }
  return combined;
}

/**
 * Extracts and sanitizes Markdown from Sarvam Doc AI download bytes (ZIP archive or text payload).
 */
export function extractMarkdownFromVisionPayload(
  fileBytes: Uint8Array,
  contentType = '',
): string {
  let rawMarkdown = '';

  const isZip =
    fileBytes.length > 4 &&
    new DataView(fileBytes.buffer, fileBytes.byteOffset, fileBytes.byteLength).getUint32(0, true) === 0x04034b50;

  if (isZip) {
    const extracted = parseZipInMem(fileBytes);
    const mdEntries = Object.entries(extracted)
      .filter(([name, text]) => name.toLowerCase().endsWith('.md') && text.trim().length > 0)
      .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));

    const combinedDoc = mdEntries.find(([name]) => /(^|\/)document\.md$/i.test(name));
    rawMarkdown = combinedDoc
      ? combinedDoc[1]
      : mdEntries.map(([, text]) => text.trim()).join('\n\n');
  } else {
    const ct = contentType.toLowerCase();
    const isBinary =
      ct.startsWith('image/') ||
      ct.includes('application/pdf') ||
      ct.includes('application/octet-stream');
    if (isBinary) {
      throw new AppError(
        'UPSTREAM_ERROR',
        `Unexpected binary document parser response (${contentType}).`,
      );
    }

    const decoded = new TextDecoder('utf-8').decode(fileBytes);
    if (ct.includes('application/json')) {
      try {
        const parsed = JSON.parse(decoded) as Record<string, unknown>;
        const candidate = parsed.markdown ?? parsed.text ?? parsed.content;
        rawMarkdown = typeof candidate === 'string' ? candidate : decoded;
      } catch {
        rawMarkdown = decoded;
      }
    } else {
      rawMarkdown = decoded;
    }
  }

  const sanitized = sanitizeOcrMarkdown(rawMarkdown);
  if (rawMarkdown.length > sanitized.length) {
    log.warn(`Sanitized oversized OCR markdown output (originalChars=${rawMarkdown.length}, finalChars=${sanitized.length})`, {
      route: '/api/vision',
    });
  }
  return sanitized;
}

/**
 * Extracts markdown files from Sarvam Doc AI's upstream ZIP output in memory.
 * Enforces strict entry-count, size, compression-ratio, and .md-only allowlist bounds.
 */
function parseZipInMem(bytes: Uint8Array): Record<string, string> {
  const files: Record<string, string> = {};
  const eocdSig = new Uint8Array([0x50, 0x4b, 0x05, 0x06]);
  const eocdOffset = findLastBytes(bytes, eocdSig);
  if (eocdOffset === -1 || eocdOffset + 22 > bytes.length) return files;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const utf8 = new TextDecoder('utf-8');
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const totalEntries = view.getUint16(eocdOffset + 10, true);

  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new AppError(
      'UPSTREAM_ERROR',
      `Upstream archive exceeded maximum entry limit (${totalEntries} > ${MAX_ZIP_ENTRIES}).`,
    );
  }
  if (cdOffset >= bytes.length) return files;

  let totalInflatedBytes = 0;
  let cur = cdOffset;

  for (let i = 0; i < totalEntries && cur <= bytes.length - 46; i++) {
    if (view.getUint32(cur, true) !== 0x02014b50) break;
    const method = view.getUint16(cur + 10, true);
    const compSize = view.getUint32(cur + 20, true);
    const uncompSizeHeader = view.getUint32(cur + 24, true);
    const nameLen = view.getUint16(cur + 28, true);
    const extraLen = view.getUint16(cur + 30, true);
    const commentLen = view.getUint16(cur + 32, true);
    const localHeaderOffset = view.getUint32(cur + 42, true);

    if (cur + 46 + nameLen > bytes.length) break;
    const name = utf8.decode(bytes.subarray(cur + 46, cur + 46 + nameLen));
    cur += 46 + nameLen + extraLen + commentLen;

    // Only unpack safe markdown entries from Sarvam output
    if (name.includes('..') || name.includes('\0') || !name.toLowerCase().endsWith('.md')) {
      continue;
    }

    if (uncompSizeHeader > MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES) {
      throw new AppError('UPSTREAM_ERROR', 'Upstream archive entry exceeded uncompressed size limit.');
    }

    if (localHeaderOffset + 30 > bytes.length) continue;
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataOffset = localHeaderOffset + 30 + localNameLen + localExtraLen;

    if (dataOffset + compSize > bytes.length) continue;
    const compData = bytes.subarray(dataOffset, dataOffset + compSize);

    if (method === 0) {
      if (compData.byteLength > MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES) {
        throw new AppError('UPSTREAM_ERROR', 'Upstream archive entry exceeded uncompressed size limit.');
      }
      totalInflatedBytes += compData.byteLength;
      if (totalInflatedBytes > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES) {
        throw new AppError('UPSTREAM_ERROR', 'Upstream archive exceeded cumulative uncompressed limit.');
      }
      files[name] = utf8.decode(compData);
    } else if (method === 8) {
      if (compData.byteLength > 0 && uncompSizeHeader / compData.byteLength > MAX_ZIP_COMPRESSION_RATIO) {
        throw new AppError('UPSTREAM_ERROR', 'Upstream archive entry exceeded compression ratio limit.');
      }

      let inflated: Buffer;
      try {
        inflated = zlib.inflateRawSync(compData, {
          maxOutputLength: MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES,
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/buffer|length|limit/i.test(msg)) {
          throw new AppError('UPSTREAM_ERROR', 'Upstream archive entry exceeded safe decompression limit.');
        }
        continue;
      }

      if (
        (compData.byteLength === 0 && inflated.byteLength > 0) ||
        (compData.byteLength > 0 && inflated.byteLength / compData.byteLength > MAX_ZIP_COMPRESSION_RATIO)
      ) {
        throw new AppError('UPSTREAM_ERROR', 'Upstream archive exceeded compression ratio safety limit.');
      }

      totalInflatedBytes += inflated.byteLength;
      if (totalInflatedBytes > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES) {
        throw new AppError('UPSTREAM_ERROR', 'Upstream archive exceeded cumulative uncompressed limit.');
      }

      files[name] = utf8.decode(
        new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength),
      );
    }
  }

  return files;
}

export function createVisionJobState(preflightPages: number): VisionJobState {
  const jobId = `job_vis_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const jobState: VisionJobState = {
    jobId,
    state: 'processing',
    progress: 10,
    pages: preflightPages,
    createdAt: Date.now(),
  };
  jobs.set(jobId, jobState);

  const fifteenMinsAgo = Date.now() - 15 * 60_000;
  for (const [id, j] of jobs.entries()) {
    if (j.createdAt < fifteenMinsAgo) jobs.delete(id);
  }
  return jobState;
}

export async function startVisionJob(
  fileBuffer: Uint8Array,
  fileName: string,
  knownPages?: number,
  apiKey?: string,
): Promise<{ jobId: string }> {
  // 1. Magic byte check (rejects archives & renamed binaries)
  const fileType = validateFileMagic(fileBuffer);
  const preflightPages =
    knownPages ?? (fileType === 'pdf' ? inspectPdfBeforeUpload(fileBuffer) : 1);

  const jobState = createVisionJobState(preflightPages);
  const { jobId } = jobState;

  // Asynchronously execute Sarvam Document AI pipeline
  (async () => {
    try {
      const mime =
        fileType === 'pdf'
          ? 'application/pdf'
          : fileType === 'png'
            ? 'image/png'
            : fileType === 'webp'
              ? 'image/webp'
              : 'image/jpeg';

      const formData = new FormData();
      formData.append(
        'file',
        new Blob([fileBuffer as unknown as BlobPart], { type: mime }),
        fileName,
      );
      formData.append('output_format', 'md');
      formData.append('language', 'en-IN');

      // 1. Submit Doc AI parsing job
      const startRes = await sarvamFetch<{ job_id: string }>(
        '/doc-ai/v1/job/parse',
        {
          method: 'POST',
          body: formData,
        },
        { timeoutMs: 30_000, apiKey },
      );

      const sarvamJobId = startRes.job_id;
      if (!sarvamJobId) {
        throw new Error('Sarvam Doc AI did not return a job_id');
      }

      // 2. Poll Sarvam for completion
      const pollStartTime = Date.now();
      let statusData: { status: string; usage?: { pages_total?: number } } | null = null;

      while (Date.now() - pollStartTime < 60_000) {
        await new Promise((r) => setTimeout(r, 2000));
        const res = await sarvamFetch<{ status: string; usage?: { pages_total?: number } }>(
          `/doc-ai/v1/job/${sarvamJobId}/status`,
          { method: 'GET' },
          { timeoutMs: 15_000, apiKey },
        );

        const elapsed = Date.now() - pollStartTime;
        jobState.progress = Math.min(85, Math.round(20 + (elapsed / 60_000) * 65));

        if (res.status === 'completed' || res.status === 'partially_completed') {
          statusData = res;
          break;
        } else if (res.status === 'failed' || res.status === 'rejected') {
          throw new Error(`Sarvam Document AI job failed with status: ${res.status}`);
        }
      }

      if (!statusData) {
        throw new Error('Document processing timed out after 60 seconds.');
      }

      // 3. Get download URL
      const dlRes = await sarvamFetch<{ url: string }>(
        `/doc-ai/v1/job/${sarvamJobId}/download-url`,
        { method: 'GET' },
        { timeoutMs: 15_000 },
      );

      if (!dlRes.url) {
        throw new Error('Sarvam did not return a document download URL.');
      }

      // 4. Download and unpack parsed markdown with strict byte limits
      const fileRes = await fetch(dlRes.url);
      if (!fileRes.ok) {
        throw new Error(`Failed to download parsed document: HTTP ${fileRes.status}`);
      }

      const fileBytes = await readResponseBytesBounded(fileRes, MAX_VISION_DOWNLOAD_BYTES);
      const markdown = extractMarkdownFromVisionPayload(
        fileBytes,
        fileRes.headers.get('content-type') || '',
      );

      const pageCount = statusData.usage?.pages_total || preflightPages || 1;
      if (pageCount > MAX_PDF_PAGES_PER_DOC) {
        throw new AppError(
          'FILE_UNSUPPORTED',
          `Document exceeds maximum ${MAX_PDF_PAGES_PER_DOC} pages limit.`,
        );
      }

      // Extract contacts from parsed markdown
      const { contacts } = extractContactsFromText(markdown, jobId);

      // Update state to done
      jobState.state = 'done';
      jobState.progress = 100;
      jobState.pages = pageCount;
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
