/**
 * Vision status polling route.
 * Returns state, progress, markdown per page, extracted fields and contacts.
 */
import { getVisionJob } from '@/server/providers/vision';
import { AppError } from '@/server/errors';
import { apiHandler } from '@/server/middleware';

export const runtime = 'nodejs';

export const GET = apiHandler({
  handler: async (_body, _ctx, req) => {
    const { searchParams } = new URL(req.url);
    const jobId = searchParams.get('jobId');

    if (!jobId) {
      throw new AppError('VALIDATION_FAILED', "Missing 'jobId' query parameter.");
    }

    const job = getVisionJob(jobId);
    if (!job) {
      throw new AppError('VALIDATION_FAILED', `No job found with ID: ${jobId}`);
    }

    return Response.json({
      state: job.state,
      progress: job.progress,
      pages: job.pages,
      markdown: job.markdown,
      fields: job.fields,
      contacts: job.contacts,
      error: job.error,
    });
  },
});
