import { createContainer } from '../composition/container.js';
import { InMemoryEmailSpy } from '../shared/email-port.js';
import { loadEnv } from '../shared/env.js';
import { AppError } from '../shared/errors.js';
import { isDatabaseError, serializeError } from '../shared/log-serializers.js';
import { runSampleSeed } from './sample-seed/run-sample-seed.js';

async function main(): Promise<void> {
  const container = createContainer(loadEnv(), {
    emailPort: new InMemoryEmailSpy(),
    enableRateLimit: false,
  });

  try {
    const result = await runSampleSeed(process.argv.slice(2), {
      container,
      allowedTenants: process.env.SAMPLE_SEED_TENANTS,
    });
    console.log(JSON.stringify({ ok: true, ...result }));
  } finally {
    await container.close();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Sample seeding failed';
  console.error(
    JSON.stringify({
      ok: false,
      error: isDatabaseError(error) ? serializeError(error) : message,
      ...(error instanceof AppError ? { code: error.code, details: error.details } : {}),
    }),
  );
  process.exit(1);
});
