import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { CaptureKind, CaptureSource, Captures } from './capture.js';
import { allowedOrigin } from './ptyRoutes.js';

export interface CaptureDependencies {
  captures: Captures;
  /** Throws unless the caller may attach to this terminal. Says whether it is a PTY page terminal. */
  authorize: (kind: CaptureKind, id: string) => Promise<{ pty: boolean }>;
  source: (kind: CaptureKind, id: string) => CaptureSource;
  blocked: () => boolean;
}

type Target = { kind: CaptureKind; id: string };
function targetOf(body: unknown): Target {
  const { kind, id } = (body ?? {}) as { kind?: unknown; id?: unknown };
  if ((kind !== 'hc' && kind !== 'shell') || typeof id !== 'string' || id.length > 200 ||
      !/^[a-zA-Z0-9._:/][a-zA-Z0-9._:/-]*$/.test(id)) {
    throw Object.assign(new Error('Invalid capture target'), { statusCode: 400 });
  }
  return { kind, id };
}

export function registerCaptureRoutes(app: FastifyInstance, { captures, authorize, source, blocked }: CaptureDependencies) {
  const origin = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!allowedOrigin(req.headers.origin)) return reply.code(403).send({ error: 'Origin denied' });
  };

  app.get('/api/captures', { preValidation: origin }, async () => ({ captures: captures.list() }));

  app.post('/api/captures', { preValidation: origin }, async req => {
    const { kind, id } = targetOf(req.body);
    const { pty } = await authorize(kind, id);
    return captures.start(kind, id, pty, source(kind, id));
  });

  app.post('/api/captures/end', { preValidation: origin }, async (req, reply) => {
    const { kind, id } = targetOf(req.body);
    const capture = captures.peek(kind, id);
    if (!capture) return reply.code(404).send({ error: 'No capture is running for this terminal' });
    // An ended capture may outlive its terminal, so there is nothing left to check but the lock.
    if (capture.state === 'recording') await authorize(kind, id);
    else if (blocked() && (capture.pty || kind === 'shell')) {
      return reply.code(423).send({ error: 'PTY attach is blocked' });
    }
    return captures.finish(kind, id);
  });

  app.post('/api/captures/discard', { preValidation: origin }, async req => {
    const { kind, id } = targetOf(req.body);
    captures.discard(kind, id);
    return { ok: true };
  });
}
