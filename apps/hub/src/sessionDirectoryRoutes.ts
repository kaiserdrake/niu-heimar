import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { hasPairedBrowser, pairingMode } from './pairing.js';
import { DirectoryError, type createSessionDirectory } from './sessionDirectory.js';

export function registerSessionDirectoryRoutes(
  app: FastifyInstance,
  directories: ReturnType<typeof createSessionDirectory>,
  blocked: () => boolean,
) {
  function authorize(req: FastifyRequest, reply: FastifyReply) {
    if (blocked()) {
      reply.code(423).send({ error: 'Unlock to access session directories.' });
      return false;
    }
    if (pairingMode() !== 'off' && !hasPairedBrowser(req)) {
      reply.code(401).send({ error: 'Pair this browser to access session directories.', code: 'pairing_required' });
      return false;
    }
    return true;
  }

  type Body = { machineId: string; path: string; showHidden?: boolean };
  for (const action of ['check', 'list']) {
    app.post<{ Body: Body }>(`/api/session-directories/${action}`, async (req, reply) => {
      if (!authorize(req, reply)) return reply;
      const { machineId, path, showHidden = false } = req.body ?? {};
      if (typeof machineId !== 'string' || typeof path !== 'string' || typeof showHidden !== 'boolean') {
        throw new DirectoryError('directory_invalid');
      }
      return action === 'list'
        ? directories.listDirectory(machineId, path, showHidden)
        : directories.checkDirectory(machineId, path);
    });
  }
  return authorize;
}
