import { createContainer } from '../composition/container.js';
import { InMemoryEmailSpy } from '../shared/email-port.js';
import { loadEnv } from '../shared/env.js';
import { isDatabaseError, serializeError } from '../shared/log-serializers.js';
import { seedDemoAccounts } from './seed-demo-data.js';

async function main(): Promise<void> {
  const env = loadEnv();
  const container = createContainer(env, {
    emailPort: new InMemoryEmailSpy(),
    enableRateLimit: false,
  });

  try {
    const result = await seedDemoAccounts(container);
    console.log(JSON.stringify({ ok: true, ...result }));
  } finally {
    await container.close();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Demo account seeding failed';
  console.error(
    JSON.stringify({ ok: false, error: isDatabaseError(error) ? serializeError(error) : message }),
  );
  process.exit(1);
});
