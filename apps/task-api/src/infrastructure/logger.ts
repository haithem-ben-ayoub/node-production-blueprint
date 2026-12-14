import { pino, type DestinationStream, type Logger } from 'pino';

/**
 * Paths masked in every log line. Request/response shapes follow Fastify's serializers (Lot 4);
 * the wildcard entries catch credentials inside any logged object, one level deep.
 */
export const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  'headers.authorization',
  'headers.cookie',
  'password',
  'currentPassword',
  'newPassword',
  'token',
  'sessionToken',
  'tokenHash',
  'databaseUrl',
  '*.password',
  '*.currentPassword',
  '*.newPassword',
  '*.token',
  '*.sessionToken',
  '*.tokenHash',
  '*.databaseUrl',
] as const;

export function createLogger(
  options: { readonly level: string; readonly name?: string },
  destination?: DestinationStream,
): Logger {
  return pino(
    {
      name: options.name ?? 'task-api',
      level: options.level,
      redact: { paths: [...REDACTED_PATHS], censor: '[REDACTED]' },
      // Stable, machine-friendly output: ISO time, level as a label.
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: { level: (label) => ({ level: label }) },
    },
    destination,
  );
}
