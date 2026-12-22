import { createContainer } from '../composition/container.js';
import { InMemoryEmailSpy } from '../shared/email-port.js';
import { loadEnv } from '../shared/env.js';
import { AppError } from '../shared/errors.js';
import { isDatabaseError, serializeError } from '../shared/log-serializers.js';
import { runDomains } from './domains/run-domains.js';

async function main(): Promise<void> {
  const container = createContainer(loadEnv(), {
    emailPort: new InMemoryEmailSpy(),
    enableRateLimit: false,
  });

  try {
    const result = await runDomains(process.argv.slice(2), { container });
    console.log(JSON.stringify({ ok: true, ...result }, null, 2));
  } finally {
    await container.close();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'The domains command failed';
  console.error(
    JSON.stringify({
      ok: false,
      error: isDatabaseError(error) ? serializeError(error) : message,
      ...(error instanceof AppError ? { code: error.code } : {}),
    }),
  );
  process.exit(1);
});
