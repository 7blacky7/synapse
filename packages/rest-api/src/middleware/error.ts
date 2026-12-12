/**
 * Synapse API - Error Handler
 */

import { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { TotpSperre } from '../services/auth.js';

/**
 * Globaler Error Handler
 */
export function errorHandler(
  error: FastifyError,
  request: FastifyRequest,
  reply: FastifyReply
): void {
  if (error instanceof TotpSperre) {
    reply.headers(error.headers).code(error.statusCode).send({ success: false,
      error: { code: error.code, message: error.message } });
    return;
  }
  console.error(`[Synapse API] Fehler:`, error);

  const statusCode = error.statusCode || 500;

  reply.status(statusCode).send({
    success: false,
    error: {
      message: error.message,
      code: error.code || 'INTERNAL_ERROR',
    },
  });
}
