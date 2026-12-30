import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConfigError } from './env.ts';
import { describeError, type Logger } from './log.ts';

export interface ServeOptions {
  host: string;
  port: number;
  log: Logger;
  /** Releases application resources after HTTP has stopped. */
  onClose: () => void | Promise<void>;
}

const SHUTDOWN_GRACE_MS = 5000;

export function serve(listener: RequestListener, options: ServeOptions): Server {
  const { host, port, log, onClose } = options;
  const server = createServer({ maxHeaderSize: 16 * 1024, requestTimeout: 15_000, headersTimeout: 10_000 }, listener);
  server.keepAliveTimeout = 5000;
  server.on('error', (error) => {
    log('server_error', { error: describeError(error) });
    process.exit(1);
  });
  server.listen(port, host, () => {
    log('listening', { host, port: (server.address() as AddressInfo).port });
  });

  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    log('stopping');
    const force = setTimeout(() => server.closeAllConnections(), SHUTDOWN_GRACE_MS);
    server.close(() => {
      clearTimeout(force);
      Promise.resolve(onClose()).then(
        () => {
          log('stopped');
          process.exit(0);
        },
        (error: unknown) => {
          log('stop_failed', { error: describeError(error) });
          process.exit(1);
        },
      );
    });
    server.closeIdleConnections();
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  return server;
}

/** Reports a startup problem without a stack trace or any configured value, then exits. */
export function failStartup(log: Logger, error: unknown): never {
  log('startup_failed', { error: error instanceof ConfigError ? error.message : describeError(error) });
  process.exit(1);
}
