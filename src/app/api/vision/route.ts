/**
 * Document Vision upload route.
 * Validates file type, magic bytes, and PDF page limits before starting OCR job.
 */
import { formDataHandler } from '@/server/middleware';
import {
  inspectPdfBeforeUpload,
  startVisionJob,
  validateFileMagic,
} from '@/server/providers/vision';
import { getActiveAiConfig } from '@/server/providers/resolve';
import { checkDailyLimit } from '@/server/rate-limit';
import { AppError } from '@/server/errors';
import {
  MAX_DOCUMENT_SIZE_BYTES,
  validateDocumentFile,
} from '@/lib/document-validation';

export const runtime = 'nodejs';
export const maxDuration = 60;

export const POST = formDataHandler(async (formData, ctx) => {
  const file = formData.get('file') as File | null;
  if (!file) {
    throw new AppError(
      'VALIDATION_FAILED',
      "Missing 'file' field in form data.",
    );
  }

  const basicValidation = validateDocumentFile({
    name: file.name,
    size: file.size,
    type: file.type,
  });
  if (!basicValidation.valid) {
    throw new AppError(
      'FILE_UNSUPPORTED',
      basicValidation.error || 'Unsupported file.',
    );
  }

  if (file.size > MAX_DOCUMENT_SIZE_BYTES) {
    throw new AppError(
      'FILE_UNSUPPORTED',
      `File size exceeds ${Math.round(MAX_DOCUMENT_SIZE_BYTES / (1024 * 1024))}MB limit.`,
    );
  }

  const arrayBuffer = await file.arrayBuffer();
  const uint8 = new Uint8Array(arrayBuffer);

  // Pre-Sarvam magic byte check (blocks renamed ZIPs/archives, supports PDF/PNG/JPG/WebP)
  const fileType = validateFileMagic(uint8);
  const pageCount = fileType === 'pdf' ? inspectPdfBeforeUpload(uint8) : 1;

  // Check daily page cap scoped by authenticated userId weighted by pageCount (bypassed when using own Vision API key)
  const isByok = getActiveAiConfig().vision.isByok;
  if (!isByok) {
    const allowed = await checkDailyLimit(ctx.userId, 'vision', pageCount);
    if (!allowed) {
      throw new AppError(
        'RATE_LIMITED',
        'Daily document vision processing limit reached.',
      );
    }
  }

  const { jobId } = await startVisionJob(uint8, file.name, pageCount);

  return Response.json({ jobId });
});
