import { createContainer } from '../composition/container.js';
import { SmtpEmailAdapter, smtpConfigFromEnv } from '../shared/email-port.js';
import { loadEnv } from '../shared/env.js';
import { AppError } from '../shared/errors.js';
import { isDatabaseError, serializeError } from '../shared/log-serializers.js';
import { runOnboard } from './onboarding/run-onboard.js';

const MESSAGES = {
  created: 'Shop created',
  already_exists:
    'This shop already exists; nothing was changed. If the owner cannot sign in, they can use "Forgot password"',
  dry_run: 'Dry run; nothing was written',
} as const;

async function main(): Promise<void> {
  const env = loadEnv();
  const smtp = new SmtpEmailAdapter(smtpConfigFromEnv(env));
  let emailFailed = false;
  const container = createContainer(env, {
    enableRateLimit: false,
    emailPort: {
      sendEmail: async (message) => {
        try {
          await smtp.sendEmail(message);
        } catch (error) {
          emailFailed = true;
          throw error;
        }
      },
    },
  });

  try {
    const result = await runOnboard(process.argv.slice(2), {
      container,
      emailFailed: () => emailFailed,
    });
    console.log(JSON.stringify({ ok: true, message: MESSAGES[result.status], ...result }));
  } finally {
    await container.close();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Onboarding failed';
  console.error(
    JSON.stringify({
      ok: false,
      error: isDatabaseError(error) ? serializeError(error) : message,
      ...(error instanceof AppError ? { code: error.code, details: error.details } : {}),
    }),
  );
  process.exit(1);
});
