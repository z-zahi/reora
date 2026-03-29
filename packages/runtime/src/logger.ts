import type { Logger } from "@reora/compiler";

export function withRequestFields(
  logger: Logger,
  requestId: string,
): Logger {
  const decorate = (fields?: Record<string, unknown>) => ({
    requestId,
    ...(fields ?? {}),
  });

  return {
    debug(message, fields) {
      logger.debug(message, decorate(fields));
    },
    info(message, fields) {
      logger.info(message, decorate(fields));
    },
    warn(message, fields) {
      logger.warn(message, decorate(fields));
    },
    error(message, fields) {
      logger.error(message, decorate(fields));
    },
  };
}
