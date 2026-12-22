import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { type Browser, expect, type Page, test } from '@playwright/test';

const MAILPIT_API_URL = process.env.MAILPIT_API_URL ?? 'http://localhost:8029';
const WEB_PUBLIC_ORIGIN = process.env.WEB_PUBLIC_ORIGIN ?? 'http://localhost:3000';
const ROOT_DIR = path.resolve(import.meta.dirname, '../../..');
const VERIFY_EMAIL_URL_RE = new RegExp(
  `${WEB_PUBLIC_ORIGIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/api/auth/verify-email\\?[^\\s"'<>]+`,
);

interface MailpitSummaryMessage {
  ID: string;
  To: Array<{ Address: string }>;
  Subject: string;
}

interface MailpitListResponse {
  messages: MailpitSummaryMessage[];
}

interface MailpitMessageDetail {
  Text?: string;
  HTML?: string;
}

async function waitForMailpitUrl(email: string, pattern: RegExp): Promise<string> {
  const deadline = Date.now() + 20_000;
  const normalizedTarget = email.toLowerCase();

  while (Date.now() < deadline) {
    const listRes = await fetch(`${MAILPIT_API_URL}/api/v1/messages?limit=50`);
    if (listRes.ok) {
      const data = (await listRes.json()) as MailpitListResponse;
      const matchingMessages = data.messages.filter((msg) =>
        msg.To.some((recipient) => recipient.Address.toLowerCase() === normalizedTarget),
      );

      for (const match of matchingMessages) {
        const detailRes = await fetch(`${MAILPIT_API_URL}/api/v1/message/${match.ID}`);
        if (detailRes.ok) {
          const detail = (await detailRes.json()) as MailpitMessageDetail;
          const bodyText = detail.Text ?? detail.HTML ?? '';
          const urlMatch = bodyText.match(pattern);
          if (urlMatch) {
            return urlMatch[0].replaceAll('&amp;', '&');
          }
        }
      }
    }

    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error(`Timed out waiting for Mailpit email matching ${pattern} for ${email}`);
}

async function registerAndVerifyUser(
  page: Page,
  params: { name: string; email: string; password: string },
) {
  await page.goto('/register');
  await page.getByLabel('Full name').fill(params.name);
  await page.getByLabel('Work email').fill(params.email);
  await page.getByLabel('Password', { exact: true }).fill(params.password);
  await page.getByRole('button', { name: 'Create account' }).click();

  await expect(page.getByTestId('register-success')).toBeVisible();

  const verificationUrl = await waitForMailpitUrl(params.email, VERIFY_EMAIL_URL_RE);
  await page.goto(verificationUrl);
  await expect(page).toHaveURL(/\/dashboard/);
}

function bootstrapOfficeForE2e(tenantId: string, officeId: string, ownerEmail: string): void {
  const script = `
    const { loadEnv, loadEnvFiles } = require('./src/shared/env.ts');
    const { createDatabase } = require('./src/db/client.ts');
    const { asOfficeId, asTenantId } = require('./src/modules/authz/index.ts');
    const { DrizzleAuthzRepository } = require('./src/modules/authz/infrastructure/authz-repository.ts');
    const { DrizzleTenancyRepository } = require('./src/modules/tenancy/infrastructure/tenancy-repository.ts');
    const { DrizzleOfficeModuleRepository } = require('./src/modules/tenancy/infrastructure/office-module-repository.ts');
    loadEnvFiles();
    const env = loadEnv();
    const { pool, db } = createDatabase(env.DATABASE_URL);
    (async () => {
      try {
        const tid = asTenantId(process.argv[1] ?? '');
        const oid = asOfficeId(process.argv[2] ?? '');
        const email = process.argv[3] ?? '';
        const moduleRepo = new DrizzleOfficeModuleRepository(db);
        for (const moduleKey of ['members', 'roles', 'clients']) {
          await moduleRepo.enableModule({
            tenantId: tid,
            officeId: oid,
            moduleKey,
            enabledBy: null,
          });
        }
        const authzRepo = new DrizzleAuthzRepository(db);
        const systemRoles = await authzRepo.ensureSystemRolesSeeded();
        const tenancyRepo = new DrizzleTenancyRepository(db);
        const ownerMembership = await tenancyRepo.findMembershipByTenantAndEmail(tid, email);
        if (!ownerMembership) {
          throw new Error('Owner membership not found for ' + email);
        }
        await tenancyRepo.insertOfficeAssignment({
          tenantId: tid,
          officeId: oid,
          membershipId: ownerMembership.id,
          roleId: systemRoles.office_owner,
        });
        await authzRepo.insertCustomRole({
          tenantId: tid,
          officeId: oid,
          scopeType: 'office',
          key: 'office-manager',
          name: 'Office Manager',
          permissions: [
            'office.profile.read',
            'office.profile.update',
            'office.member.read',
            'office.member.add',
            'office.member.update',
            'office.member.assign_role',
            'office.role.read',
            'shared.audit.event.read',
          ],
        });
        await authzRepo.insertCustomRole({
          tenantId: tid,
          officeId: oid,
          scopeType: 'office',
          key: 'office-member',
          name: 'Office Member',
          permissions: ['office.profile.read', 'office.member.read', 'office.role.read'],
        });
      } finally {
        await pool.end();
      }
    })().catch((err) => {
      console.error(err);
      process.exit(1);
    });
  `;
  // Run tsx with Node, not through `pnpm.cmd`: that needs a shell, and cmd.exe cuts the
  // multi-line script at its first newline.
  const apiDir = path.join(ROOT_DIR, 'apps/api');
  const tsxCli = createRequire(path.join(apiDir, 'package.json')).resolve('tsx/cli');
  execFileSync(process.execPath, [tsxCli, '-e', script, '--', tenantId, officeId, ownerEmail], {
    cwd: apiDir,
    stdio: 'pipe',
  });
}

test('enforces sub-platform login, office scope, forgot/reset password, ownership promotion to universal account, and subdomain routing', async ({
  browser,
}: {
  browser: Browser;
}) => {
  test.setTimeout(120_000);
  const uniqueSuffix = `${Date.now()}-${Math.floor(Math.random() * 10_000)}`;
  const password = 'E2eStrongPassword#2026!';
  const newManagerPassword = 'NewManagerPassword#2026!';

  const owner = {
    name: 'Layer Owner',
    email: `layer-owner-${uniqueSuffix}@qrew.test`,
    password,
  };
  const manager = {
    name: 'Branch Manager',
    email: `layer-manager-${uniqueSuffix}@qrew.test`,
    password,
  };
  const teammate = {
    name: 'Branch Teammate',
    email: `layer-teammate-${uniqueSuffix}@qrew.test`,
    password,
  };

  const tenantName = `ThreeLayer Corp ${uniqueSuffix}`;
  const tenantSlug = `threelayer-${uniqueSuffix}`;
  const dhakaSlug = `dhaka-${uniqueSuffix}`;
  const ctgSlug = `ctg-${uniqueSuffix}`;
  const minimalRoleKey = `branch-staff-${uniqueSuffix}`;
  const officeRoleKey = `dhaka-auditor-${uniqueSuffix}`;

  const escapedOrigin = WEB_PUBLIC_ORIGIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const inviteAcceptRe = new RegExp(
    `${escapedOrigin}/t/${tenantSlug}/invitations/accept\\?token=[^\\s"'<>]+`,
  );
  const resetPasswordRe = new RegExp(
    `${escapedOrigin}/t/${tenantSlug}/reset-password\\?token=[^\\s"'<>]+`,
  );

  const ownerContext = await browser.newContext();
  const ownerPage = await ownerContext.newPage();

  const managerContext = await browser.newContext();
  const managerPage = await managerContext.newPage();

  const teammateContext = await browser.newContext();
  const teammatePage = await teammateContext.newPage();

  try {
    await registerAndVerifyUser(ownerPage, owner);

    // Owner creates Tenant on Universal Hub and opens /t/[slug]/dashboard
    await ownerPage.getByLabel('Tenant name').fill(tenantName);
    await ownerPage.getByLabel('Tenant slug').fill(tenantSlug);
    await ownerPage.getByRole('button', { name: 'Create tenant' }).click();
    await expect(ownerPage.getByTestId(`tenant-item-${tenantSlug}`)).toBeVisible();
    await ownerPage.getByTestId(`open-tenant-workspace-${tenantSlug}`).click();
    await expect(ownerPage).toHaveURL(new RegExp(`/t/${tenantSlug}/dashboard$`));

    const tenantId = (await ownerPage.getByTestId('active-tenant-id').textContent())?.trim() ?? '';
    expect(tenantId).toMatch(/^[0-9a-f-]{36}$/i);

    await ownerPage.getByTestId('nav-tab-offices').click();
    await ownerPage.getByLabel('Office name').fill('Dhaka HQ');
    await ownerPage.getByLabel('Office slug').fill(dhakaSlug);
    await ownerPage.getByRole('button', { name: 'Create office' }).click();
    await expect(ownerPage.getByTestId(`office-item-${dhakaSlug}`)).toBeVisible();

    await ownerPage.getByLabel('Office name').fill('Chattogram Branch');
    await ownerPage.getByLabel('Office slug').fill(ctgSlug);
    await ownerPage.getByRole('button', { name: 'Create office' }).click();
    await expect(ownerPage.getByTestId(`office-item-${ctgSlug}`)).toBeVisible();

    const ctgHref = await ownerPage.getByTestId(`open-office-${ctgSlug}`).getAttribute('href');
    expect(ctgHref).toBeTruthy();

    const dhakaHref = await ownerPage.getByTestId(`open-office-${dhakaSlug}`).getAttribute('href');
    const dhakaId = dhakaHref?.split('/').pop() ?? '';
    expect(dhakaId).toMatch(/^[0-9a-f-]{36}$/i);
    bootstrapOfficeForE2e(tenantId, dhakaId, owner.email);

    // Owner creates minimal tenant role (`tenant.read` only, no tenant-wide office.read)
    await ownerPage.getByTestId('nav-tab-roles').click();
    await ownerPage.getByLabel('Role name').fill('Branch Staff');
    await ownerPage.getByLabel('Role key').fill(minimalRoleKey);
    await ownerPage.locator('#perm-filter').fill('tenant.read');
    await ownerPage.getByLabel('tenant.read').check();
    await ownerPage.getByTestId('create-custom-role-btn').click();
    await expect(ownerPage.getByTestId(`role-row-${minimalRoleKey}`)).toBeVisible();

    // Owner enters Dhaka HQ Office Scope and creates an office-specific role
    await ownerPage.getByTestId('nav-tab-offices').click();
    await ownerPage.getByTestId(`open-office-${dhakaSlug}`).click();
    await expect(ownerPage).toHaveURL(new RegExp(`/t/${tenantSlug}/offices/[^/]+$`));
    await expect(ownerPage.getByTestId('office-workspace')).toBeVisible();
    await expect(ownerPage.getByTestId('active-office-role')).toHaveText('office_owner');

    await ownerPage.getByTestId('nav-tab-roles').click();
    await ownerPage.locator('#office-role-name').fill('Dhaka Auditor');
    await ownerPage.locator('#office-role-key').fill(officeRoleKey);
    await ownerPage.locator('#office-perm-filter').fill('shared.audit.event.read');
    await ownerPage.getByLabel('shared.audit.event.read').check();
    await ownerPage.getByTestId('create-office-role-btn').click();
    await expect(ownerPage.getByTestId(`office-role-row-${officeRoleKey}`)).toBeVisible();

    await ownerPage.getByTestId('back-to-tenant-link').click();
    await expect(ownerPage).toHaveURL(new RegExp(`/t/${tenantSlug}/dashboard$`));

    // Owner invites Manager (assigned to Dhaka HQ as office_manager) & Teammate (no initial office)
    await ownerPage.getByTestId('nav-tab-members').click();
    await ownerPage.getByLabel('Invitee email').fill(manager.email);
    await ownerPage
      .locator('#invite-role')
      .selectOption({ label: `Branch Staff (${minimalRoleKey})` });
    await ownerPage.locator('#invite-office').selectOption({ label: `Dhaka HQ (${dhakaSlug})` });
    await ownerPage
      .locator('#invite-office-role')
      .selectOption({ label: 'Office Manager (office-manager)' });
    await ownerPage.getByTestId('send-invitation-btn').click();
    await expect(ownerPage.getByTestId(`invitation-row-${manager.email}`)).toBeVisible();

    await ownerPage.getByLabel('Invitee email').fill(teammate.email);
    await ownerPage
      .locator('#invite-role')
      .selectOption({ label: `Branch Staff (${minimalRoleKey})` });
    await ownerPage.locator('#invite-office').selectOption('');
    await ownerPage.getByTestId('send-invitation-btn').click();
    await expect(ownerPage.getByTestId(`invitation-row-${teammate.email}`)).toBeVisible();

    // Teammate & Manager create tenant-local accounts directly via Mailpit /t/[slug]/invitations/accept
    const teammateInviteUrl = await waitForMailpitUrl(teammate.email, inviteAcceptRe);
    await teammatePage.goto(teammateInviteUrl);
    await teammatePage.getByTestId('accept-invite-name').fill(teammate.name);
    await teammatePage.getByTestId('accept-invite-password').fill(teammate.password);
    await teammatePage.getByTestId('accept-invite-submit').click();
    await expect(teammatePage).toHaveURL(new RegExp(`/t/${tenantSlug}/dashboard$`));

    const managerInviteUrl = await waitForMailpitUrl(manager.email, inviteAcceptRe);
    await managerPage.goto(managerInviteUrl);
    await managerPage.getByTestId('accept-invite-name').fill(manager.name);
    await managerPage.getByTestId('accept-invite-password').fill(manager.password);
    await managerPage.getByTestId('accept-invite-submit').click();

    // Manager has office-only entryScope -> lands directly on Dhaka HQ Office Workspace
    await expect(managerPage).toHaveURL(new RegExp(`/t/${tenantSlug}/offices/[^/]+$`));
    await expect(managerPage.getByTestId('office-workspace')).toBeVisible();
    await expect(managerPage.getByTestId('active-office-role')).toHaveText('office-manager');
    await expect(managerPage.getByTestId('back-to-tenant-link')).toHaveCount(0);

    // Manager updates Dhaka office name (Overview tab) and assigns Teammate by email (Members tab)
    await managerPage.locator('#office-edit-name').fill('Dhaka Central');
    await managerPage.getByTestId('save-office-settings-btn').click();
    await expect(managerPage.getByTestId('office-workspace-success')).toBeVisible();
    await expect(managerPage.getByRole('heading', { name: 'Dhaka Central' })).toBeVisible();

    await managerPage.getByTestId('nav-tab-members').click();
    await managerPage.getByTestId('office-assign-email-input').fill(teammate.email);
    await managerPage
      .getByTestId('office-assign-role-select')
      .selectOption({ label: 'Office Member (office-member)' });
    await managerPage.getByTestId('office-assign-submit-btn').click();
    await expect(managerPage.getByTestId(`office-member-row-${teammate.email}`)).toBeVisible();

    // Manager attaches an existing delegable custom office role (`dhaka-auditor`) to Teammate without exceeding permissions
    await managerPage.getByTestId(`add-office-custom-role-${teammate.email}`).click();
    await expect(managerPage.getByTestId('custom-roles-member-dialog')).toBeVisible();
    await expect(managerPage.getByTestId('dialog-create-role-name')).toHaveCount(0);
    await managerPage
      .getByTestId('dialog-select-existing-custom-role')
      .selectOption({ label: `Dhaka Auditor (${officeRoleKey})` });
    await managerPage.getByTestId('dialog-attach-existing-role-btn').click();
    await expect(managerPage.getByTestId(`dialog-attached-role-${officeRoleKey}`)).toBeVisible();
    await managerPage.getByTestId('close-custom-roles-dialog-btn').click();

    await expect(
      managerPage.getByTestId(`office-member-custom-role-${teammate.email}-${officeRoleKey}`),
    ).toBeVisible();

    // Detach custom office role from member row and verify immediate removal
    await managerPage
      .getByTestId(`remove-office-custom-role-${teammate.email}-${officeRoleKey}`)
      .click();
    await expect(
      managerPage.getByTestId(`office-member-custom-role-${teammate.email}-${officeRoleKey}`),
    ).toHaveCount(0);

    // Owner opens Dhaka Office Scope -> inline-creates & attaches a new custom office role to Teammate
    const inlineOfficeRoleKey = `dhaka-crm-${uniqueSuffix}`;
    await ownerPage.getByTestId('nav-tab-offices').click();
    await ownerPage.getByTestId(`open-office-${dhakaSlug}`).click();
    await expect(ownerPage).toHaveURL(new RegExp(`/t/${tenantSlug}/offices/[^/]+$`));
    await expect(ownerPage.getByTestId('office-workspace')).toBeVisible();
    await ownerPage.getByTestId('nav-tab-members').click();
    await expect(ownerPage.getByTestId('office-members-panel')).toBeVisible();
    await ownerPage.getByTestId(`add-office-custom-role-${teammate.email}`).click();
    await ownerPage.getByTestId('dialog-create-role-name').fill('Dhaka CRM Viewer');
    await ownerPage.getByTestId('dialog-create-role-key').fill(inlineOfficeRoleKey);
    await ownerPage.getByTestId('dialog-create-role-perm-filter').fill('office.client.read');
    await ownerPage.getByTestId('dialog-perm-checkbox-office.client.read').check();
    await ownerPage.getByTestId('dialog-create-and-attach-btn').click();
    await expect(
      ownerPage.getByTestId(`dialog-attached-role-${inlineOfficeRoleKey}`),
    ).toBeVisible();
    await ownerPage.getByTestId('close-custom-roles-dialog-btn').click();
    await expect(
      ownerPage.getByTestId(`office-member-custom-role-${teammate.email}-${inlineOfficeRoleKey}`),
    ).toBeVisible();
    await ownerPage.getByTestId('back-to-tenant-link').click();
    await expect(ownerPage).toHaveURL(new RegExp(`/t/${tenantSlug}/dashboard$`));

    // Manager sees office-scoped roles (not tenant-scoped branch-staff) and office audit events
    await managerPage.getByTestId('nav-tab-roles').click();
    await expect(managerPage.getByTestId(`office-role-row-${officeRoleKey}`)).toBeVisible();
    await expect(managerPage.getByTestId(`office-role-row-${minimalRoleKey}`)).toHaveCount(0);
    await managerPage.getByTestId('nav-tab-audit').click();
    await expect(managerPage.getByTestId('office-audit-logs-table')).toBeVisible();
    await expect(managerPage.getByTestId('audit-row-office.updated').first()).toBeVisible();
    await expect(
      managerPage.getByTestId('audit-row-office_assignment.created').first(),
    ).toBeVisible();

    // Cross-office and Layer 1 (Platform Scope) isolation enforced for Manager
    await managerPage.goto(ctgHref!);
    await expect(managerPage.getByTestId('office-access-denied')).toBeVisible();

    const platformStatusRes = await managerPage.request.get('/api/v1/platform/status');
    expect(platformStatusRes.status()).toBe(401);

    // Return from denied office card back to Manager's assigned office, then test Sign out & Forgot/Reset Password
    await managerPage.getByRole('link', { name: /Back to/i }).click();
    await expect(managerPage.getByTestId('office-workspace')).toBeVisible();
    await managerPage
      .getByTestId('office-workspace')
      .getByRole('button', { name: 'Sign out' })
      .click();
    await expect(managerPage).toHaveURL(new RegExp(`/t/${tenantSlug}/login$`));

    await managerPage.getByTestId('tenant-forgot-password-link').click();
    await expect(managerPage).toHaveURL(new RegExp(`/t/${tenantSlug}/forgot-password$`));
    await managerPage.getByTestId('forgot-password-email').fill(manager.email);
    await managerPage.getByTestId('forgot-password-submit').click();
    await expect(managerPage.getByTestId('forgot-password-sent')).toBeVisible();

    const resetUrl = await waitForMailpitUrl(manager.email, resetPasswordRe);
    await managerPage.goto(resetUrl);
    await expect(managerPage).toHaveURL(new RegExp(`/t/${tenantSlug}/reset-password`));
    await managerPage.getByTestId('reset-password-input').fill(newManagerPassword);
    await managerPage.getByTestId('reset-password-confirm-input').fill(newManagerPassword);
    await managerPage.getByTestId('reset-password-submit').click();
    await expect(managerPage.getByTestId('reset-password-success')).toBeVisible();
    await managerPage.getByTestId('go-to-tenant-login-link').click();

    await managerPage.getByTestId('tenant-login-email').fill(manager.email);
    await managerPage.getByTestId('tenant-login-password').fill(newManagerPassword);
    await managerPage.getByTestId('tenant-login-submit').click();
    await expect(managerPage).toHaveURL(new RegExp(`/t/${tenantSlug}/offices/[^/]+$`));
    await expect(managerPage.getByTestId('active-office-role')).toHaveText('office-manager');

    // Ownership transfer: Owner promotes tenant-local Teammate -> universal platform user created automatically
    await ownerPage.reload();
    await ownerPage.getByTestId('nav-tab-members').click();
    await expect(ownerPage.getByTestId(`member-account-type-${teammate.email}`)).toHaveText(
      'Tenant Local',
    );
    await ownerPage.getByTestId(`transfer-owner-${teammate.email}`).click();
    await expect(ownerPage.getByText(/Tenant ownership transferred/i)).toBeVisible();

    // Teammate can now sign in on Main Platform (/login) and land on Universal Account Hub (/dashboard)
    await teammatePage.goto('/login');
    await teammatePage.locator('#login-email').fill(teammate.email);
    await teammatePage.locator('#login-password').fill(teammate.password);
    await teammatePage.getByRole('button', { name: 'Sign in' }).click();
    await expect(teammatePage).toHaveURL(/\/dashboard$/);
    await expect(teammatePage.getByTestId(`tenant-item-${tenantSlug}`)).toBeVisible();

    // Verify optional subdomain proxy rewrite renders tenant portal login seamlessly
    const port = new URL(WEB_PUBLIC_ORIGIN).port || '3000';
    const subdomainPage = await browser.newPage();
    await subdomainPage.goto(`http://${tenantSlug}.localhost:${port}/login`);
    await expect(
      subdomainPage.getByRole('heading', { name: `Sign in to ${tenantName}` }),
    ).toBeVisible();
    await subdomainPage.close();

    // Verify Main Platform demo credentials panel controls
    const demoCheckPage = await browser.newPage();
    await demoCheckPage.goto('/login');
    await expect(demoCheckPage.getByTestId('demo-credentials-panel')).toBeVisible();
    await demoCheckPage.getByTestId('fill-demo-platform-admin').click();
    await expect(demoCheckPage.locator('#login-email')).toHaveValue(
      'platform.admin.demo@qrew.local',
    );
    await expect(demoCheckPage.getByTestId('signing-layer-platform')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await demoCheckPage.getByTestId('fill-demo-tenant').click();
    await expect(demoCheckPage.locator('#login-email')).toHaveValue('tenant.demo@qrew.local');
    await expect(demoCheckPage.getByTestId('signing-layer-tenant')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await demoCheckPage.close();
  } finally {
    await ownerContext.close();
    await managerContext.close();
    await teammateContext.close();
  }
});
