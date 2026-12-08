import type { FastifyInstance } from 'fastify';
import { requireUser } from '../auth.ts';
import { env } from '../env.ts';

// The apps search KLIPY themselves, as KLIPY requires; the key is meant to sit in the client.
export async function gifRoutes(app: FastifyInstance) {
  app.get('/api/gifs/config', async (request): Promise<{ appKey: string | null }> => {
    await requireUser(request);
    return { appKey: env.KLIPY_APP_KEY || null };
  });
}
