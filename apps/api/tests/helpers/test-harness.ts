import path from 'node:path';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { createApp } from '../../src/app.js';
import {
  type AppContainer,
  type ContainerOverrides,
  createContainer,
} from '../../src/composition/container.js';
import { InMemoryEmailSpy } from '../../src/shared/email-port.js';
import { type AppEnv, loadEnv, loadEnvFiles } from '../../src/shared/env.js';
import { InMemoryObjectStorage } from '../../src/shared/object-storage-port.js';
import { FastTestPasswordHasher } from './fast-password-hasher.js';

export interface TestHarness {
  readonly env: AppEnv;
  readonly container: AppContainer;
  readonly emailSpy: InMemoryEmailSpy;
  /** Unused when the harness is created with `objectStorage: null`. */
  readonly objectStorage: InMemoryObjectStorage;
  /** Unused when the harness is created with `privateStorage: null`. */
  readonly privateStorage: InMemoryObjectStorage;
  readonly app: ReturnType<typeof createApp>;
  resetDatabase(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Points this Vitest worker at its own database (`<name>_test_<worker>`), created when missing, so
 * test files can run at the same time and never touch the database in `.env`.
 */
async function switchToWorkerDatabase(): Promise<void> {
  const url = new URL(loadEnv().DATABASE_URL);
  const base = url.pathname.slice(1).replace(/_test_\d+$/, '');
  const name = `${base}_test_${process.env.VITEST_POOL_ID ?? '1'}`;
  if (url.pathname.slice(1) === name) return;

  const admin = new pg.Client({ connectionString: url.toString() });
  await admin.connect();
  try {
    const found = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (found.rowCount === 0) {
      await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(name)}`);
    }
  } finally {
    await admin.end();
  }
  url.pathname = `/${name}`;
  process.env.DATABASE_URL = url.toString();
}

export async function createTestHarness(
  overrides: Omit<ContainerOverrides, 'emailPort' | 'passwordHasher'> & {
    useSmtp?: boolean;
    /** Keep Better Auth's real scrypt (the authn tests check the stored hash format). */
    realPasswordHasher?: boolean;
  } = {},
): Promise<TestHarness> {
  process.env.NODE_ENV = 'test';
  // The Google sign-in tests need the provider registered, whatever the developer's `.env` holds.
  loadEnvFiles();
  process.env.GOOGLE_CLIENT_ID ||= 'test-google-client-id';
  process.env.GOOGLE_CLIENT_SECRET ||= 'test-google-client-secret';
  await switchToWorkerDatabase();
  const env = loadEnv();
  const emailSpy = new InMemoryEmailSpy();
  const objectStorage = new InMemoryObjectStorage();
  const privateStorage = new InMemoryObjectStorage();

  const container = createContainer(env, {
    emailPort: overrides.useSmtp ? undefined : emailSpy,
    enableRateLimit: overrides.enableRateLimit ?? false,
    rateLimitNow: overrides.rateLimitNow,
    enforceSectionSwitches: overrides.enforceSectionSwitches ?? false,
    // Never the developer's real bucket, whatever `.env` holds.
    objectStorage: overrides.objectStorage === null ? null : objectStorage,
    privateStorage: overrides.privateStorage === null ? null : privateStorage,
    turnstile: overrides.turnstile,
    domainProbe: overrides.domainProbe,
    passwordHasher: overrides.realPasswordHasher ? undefined : new FastTestPasswordHasher(),
  });

  const migrationsFolder = path.resolve(import.meta.dirname, '../../drizzle');
  await migrate(container.db, { migrationsFolder });

  const app = createApp(container);

  const resetDatabase = async (): Promise<void> => {
    emailSpy.clear();
    await container.db.execute(
      sql`TRUNCATE TABLE
        "invoice_revisions",
        "invoices",
        "invoice_template_versions",
        "invoice_templates",
        "tenant_member_password_resets",
        "tenant_member_sessions",
        "office_assignments",
        "idempotency_keys",
        "file_stage_history",
        "ops_files",
        "file_stage_required_fields",
        "file_stage_transitions",
        "file_stages",
        "numbering_counters",
        "order_counters",
        "order_items",
        "orders",
        "storefront_channels",
        "stock_movements",
        "product_images",
        "expense_receipts",
        "product_variants",
        "products",
        "field_definitions",
        "office_settings",
        "office_modules",
        "office_module_grants",
        "tenant_module_grants",
        "tenant_invitations",
        "tenant_domains",
        "offices",
        "tenant_memberships",
        "tenants",
        "platform_security_settings",
        "subscription_plans",
        "platform_role_assignments",
        "role_permissions",
        "roles",
        "permissions",
        "audit_logs",
        "two_factor",
        "verification",
        "account",
        "session",
        "rate_limit",
        "user"
      RESTART IDENTITY CASCADE`,
    );
    await container.subscriptionPlansRepo.ensureBuiltInPlansSeeded();
  };

  return {
    env,
    container,
    emailSpy,
    objectStorage,
    privateStorage,
    app,
    resetDatabase,
    close: async () => {
      await container.close();
    },
  };
}

export class TestCookieJar {
  private readonly cookies = new Map<string, string>();

  ingest(response: Response): string[] {
    const setCookies =
      typeof response.headers.getSetCookie === 'function'
        ? response.headers.getSetCookie()
        : (() => {
            const raw = response.headers.get('set-cookie');
            return raw ? [raw] : [];
          })();

    for (const header of setCookies) {
      const firstPart = header.split(';')[0];
      if (!firstPart) continue;
      const eqIdx = firstPart.indexOf('=');
      if (eqIdx <= 0) continue;
      const name = firstPart.slice(0, eqIdx).trim();
      const value = firstPart.slice(eqIdx + 1).trim();
      if (!value) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }

    return setCookies;
  }

  toHeader(): string {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  clear(): void {
    this.cookies.clear();
  }
}

export function extractFirstUrl(text: string): string {
  const match = text.match(/https?:\/\/[^\s<>"']+/);
  if (!match) {
    throw new Error(`No URL found in email text: ${text}`);
  }
  return match[0];
}
