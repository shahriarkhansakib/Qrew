import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { createContainer } from './composition/container.js';
import { loadEnv } from './shared/env.js';
import { createErrorTracker } from './shared/error-tracker.js';

const COD_HOLD_SWEEP_INTERVAL_MS = 15 * 60 * 1000;

const env = loadEnv();
const errorTracker = createErrorTracker(env);
const container = createContainer(env, { errorTracker });
const app = createApp(container);

let codHoldSweepRunning = false;
function runCodHoldSweep(): void {
  if (codHoldSweepRunning) return;
  codHoldSweepRunning = true;
  void container.releaseExpiredCodHolds
    .execute()
    .catch((err: unknown) => {
      container.logger.error({ err }, 'Unexpected error in expired COD hold sweep');
    })
    .finally(() => {
      codHoldSweepRunning = false;
    });
}

const codHoldSweepTimer = setInterval(runCodHoldSweep, COD_HOLD_SWEEP_INTERVAL_MS);
codHoldSweepTimer.unref();

const server = serve(
  {
    fetch: app.fetch,
    port: env.PORT,
  },
  (info) => {
    container.logger.info({ port: info.port, nodeEnv: env.NODE_ENV }, 'Qrew API server listening');
    runCodHoldSweep();
  },
);

async function shutdown(signal: string): Promise<void> {
  container.logger.info({ signal }, 'Shutting down Qrew API server');
  clearInterval(codHoldSweepTimer);
  const forceExitTimer = setTimeout(() => {
    void container.close().finally(() => {
      process.exit(0);
    });
  }, 3_000);
  forceExitTimer.unref();

  server.close(async () => {
    clearTimeout(forceExitTimer);
    await container.close();
    process.exit(0);
  });

  if ('closeAllConnections' in server && typeof server.closeAllConnections === 'function') {
    server.closeAllConnections();
  }
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
