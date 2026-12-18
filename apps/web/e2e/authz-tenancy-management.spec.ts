import { type Browser, expect, type Page, test } from '@playwright/test';

const MAILPIT_API_URL = process.env.MAILPIT_API_URL ?? 'http://localhost:8029';
const WEB_PUBLIC_ORIGIN = process.env.WEB_PUBLIC_ORIGIN ?? 'http://localhost:3000';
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

test('creates tenant-local account via Mailpit invite, blocks duplicate invites until permanent delete, suspends access, and monitors audit logs', async ({
  browser,
}: {
  browser: Browser;
}) => {
  const uniqueSuffix = `${Date.now()}-${Math.floor(Math.random() * 10_000)}`;
  const password = 'E2eStrongPassword#2026!';

  const owner = {
    name: 'Org Owner',
    email: `org-owner-${uniqueSuffix}@qrew.test`,
    password,
  };
  const invitee = {
    name: 'Org Invitee',
    email: `org-invitee-${uniqueSuffix}@qrew.test`,
    password,
  };

  const tenantName = `E2E Hub ${uniqueSuffix}`;
  const tenantSlug = `e2e-hub-${uniqueSuffix}`;
  const officeName = `HQ Office ${uniqueSuffix}`;
  const officeSlug = `hq-office-${uniqueSuffix}`;
  const customRoleKey = `ops-viewer-${uniqueSuffix}`;

  const inviteAcceptRe = new RegExp(
    `${WEB_PUBLIC_ORIGIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/t/${tenantSlug}/invitations/accept\\?token=[^\\s"'<>]+`,
  );

  const ownerContext = await browser.newContext();
  const ownerPage = await ownerContext.newPage();

  const inviteeContext = await browser.newContext();
  const inviteePage = await inviteeContext.newPage();

  try {
    await registerAndVerifyUser(ownerPage, owner);

    // Create Tenant on Universal Hub and enter /t/[slug]/dashboard
    await ownerPage.getByLabel('Tenant name').fill(tenantName);
    await ownerPage.getByLabel('Tenant slug').fill(tenantSlug);
    await ownerPage.getByRole('button', { name: 'Create tenant' }).click();
    await expect(ownerPage.getByTestId(`tenant-item-${tenantSlug}`)).toBeVisible();
    await ownerPage.getByTestId(`open-tenant-workspace-${tenantSlug}`).click();
    await expect(ownerPage).toHaveURL(new RegExp(`/t/${tenantSlug}/dashboard$`));

    // Create Office inside Tenant Sub-Platform
    await ownerPage.getByTestId('nav-tab-offices').click();
    await ownerPage.getByLabel('Office name').fill(officeName);
    await ownerPage.getByLabel('Office slug').fill(officeSlug);
    await ownerPage.getByRole('button', { name: 'Create office' }).click();
    await expect(ownerPage.getByTestId(`office-item-${officeSlug}`)).toBeVisible();

    // Create custom tenant role via UI
    await ownerPage.getByTestId('nav-tab-roles').click();
    await ownerPage.getByLabel('Role name').fill('Ops Viewer');
    await ownerPage.getByLabel('Role key').fill(customRoleKey);
    await ownerPage.locator('#perm-filter').fill('office.read');
    await ownerPage.getByLabel('office.read').check();
    await ownerPage.getByTestId('create-custom-role-btn').click();
    await expect(ownerPage.getByTestId(`role-row-${customRoleKey}`)).toBeVisible();

    // Invite invitee via UI with custom role and initial office
    await ownerPage.getByTestId('nav-tab-members').click();
    await ownerPage.getByLabel('Invitee email').fill(invitee.email);
    await ownerPage
      .locator('#invite-role')
      .selectOption({ label: `Ops Viewer (${customRoleKey})` });
    await ownerPage
      .locator('#invite-office')
      .selectOption({ label: `${officeName} (${officeSlug})` });
    await ownerPage.getByTestId('send-invitation-btn').click();
    await expect(ownerPage.getByTestId(`invitation-row-${invitee.email}`)).toBeVisible();

    // Invitee does NOT register on main platform; clicks sub-platform invitation link from Mailpit
    const acceptUrl = await waitForMailpitUrl(invitee.email, inviteAcceptRe);
    await inviteePage.goto(acceptUrl);
    await expect(inviteePage.getByTestId('invitation-preview-card')).toContainText(tenantName);
    await inviteePage.getByTestId('accept-invite-name').fill(invitee.name);
    await inviteePage.getByTestId('accept-invite-password').fill(invitee.password);
    await inviteePage.getByTestId('accept-invite-submit').click();

    await expect(inviteePage).toHaveURL(new RegExp(`/t/${tenantSlug}/dashboard$`));
    await expect(inviteePage.getByTestId('workspace-account-type')).toContainText('Tenant-Local');
    await expect(inviteePage.getByTestId('back-to-universal-hub-link')).toHaveCount(0);

    // Invitee signs in on main platform /login -> rejected (no universal user was created)
    const mainLoginCheck = await inviteeContext.newPage();
    await mainLoginCheck.goto('/login');
    await mainLoginCheck.locator('#login-email').fill(invitee.email);
    await mainLoginCheck.locator('#login-password').fill(invitee.password);
    await mainLoginCheck.getByRole('button', { name: 'Sign in' }).click();
    await expect(mainLoginCheck.getByTestId('login-error')).toBeVisible();
    await mainLoginCheck.close();

    // Owner opens "+ Custom role" dialog on invitee and inline-creates & adds an extra custom role
    await ownerPage.reload();
    await ownerPage.getByTestId('nav-tab-members').click();
    await expect(ownerPage.getByTestId(`member-row-${invitee.email}`)).toBeVisible();
    await expect(ownerPage.getByTestId(`member-account-type-${invitee.email}`)).toHaveText(
      'Tenant Local',
    );

    const extraTenantRoleKey = `office-creator-${uniqueSuffix}`;
    await ownerPage.getByTestId(`add-member-custom-role-${invitee.email}`).click();
    await expect(ownerPage.getByTestId('custom-roles-member-dialog')).toBeVisible();
    await ownerPage.getByTestId('dialog-create-role-name').fill('Office Creator Extra');
    await ownerPage.getByTestId('dialog-create-role-key').fill(extraTenantRoleKey);
    await ownerPage.getByTestId('dialog-create-role-perm-filter').fill('office.create');
    await ownerPage.getByTestId('dialog-perm-checkbox-office.create').check();
    await ownerPage.getByTestId('dialog-create-and-attach-btn').click();
    await expect(ownerPage.getByTestId(`dialog-attached-role-${extraTenantRoleKey}`)).toBeVisible();
    await ownerPage.getByTestId('close-custom-roles-dialog-btn').click();
    await expect(
      ownerPage.getByTestId(`member-custom-role-${invitee.email}-${extraTenantRoleKey}`),
    ).toBeVisible();

    // Invitee now holds union permission (`office.create`) without losing base primary role (`ops-viewer`)
    const inviteeAccessBeforeDetach = await inviteePage.request.get(
      `/api/v1/t/${tenantSlug}/access-context`,
    );
    expect(inviteeAccessBeforeDetach.status()).toBe(200);
    const inviteeAccessJson = (await inviteeAccessBeforeDetach.json()) as {
      membership: { roleKey: string; permissions: string[]; customRoles: Array<{ key: string }> };
    };
    expect(inviteeAccessJson.membership.roleKey).toBe(customRoleKey);
    expect(inviteeAccessJson.membership.customRoles.map((r) => r.key)).toContain(
      extraTenantRoleKey,
    );
    expect(inviteeAccessJson.membership.permissions).toContain('office.create');

    // Removing the extra custom role immediately strips `office.create`
    await ownerPage
      .getByTestId(`remove-member-custom-role-${invitee.email}-${extraTenantRoleKey}`)
      .click();
    await expect(
      ownerPage.getByTestId(`member-custom-role-${invitee.email}-${extraTenantRoleKey}`),
    ).toHaveCount(0);

    // Owner cannot re-invite existing email while membership row exists
    await ownerPage.getByLabel('Invitee email').fill(invitee.email);
    await ownerPage.getByTestId('send-invitation-btn').click();
    await expect(ownerPage.getByText(/already exists in this tenant/i)).toBeVisible();

    // Owner suspends invitee -> invitee immediately loses access to tenant offices
    await ownerPage.getByTestId(`suspend-member-${invitee.email}`).click();
    await expect(ownerPage.getByTestId(`member-status-${invitee.email}`)).toHaveText('suspended');

    const tenantId = await ownerPage.getByTestId('active-tenant-id').textContent();
    const blockedRes = await inviteePage.request.get(`/api/v1/tenants/${tenantId}/offices`);
    expect(blockedRes.status()).toBe(403);

    // Duplicate invite is STILL blocked while member is suspended until permanently deleted
    await ownerPage.getByLabel('Invitee email').fill(invitee.email);
    await ownerPage.getByTestId('send-invitation-btn').click();
    await expect(ownerPage.getByText(/already exists in this tenant/i)).toBeVisible();

    // Permanent delete removes member row and allows re-invitation
    await ownerPage.getByTestId(`delete-member-${invitee.email}`).click();
    await expect(ownerPage.getByTestId(`member-row-${invitee.email}`)).toHaveCount(0);

    await ownerPage.getByLabel('Invitee email').fill(invitee.email);
    await ownerPage
      .locator('#invite-role')
      .selectOption({ label: `Ops Viewer (${customRoleKey})` });
    await ownerPage.getByTestId('send-invitation-btn').click();
    await expect(ownerPage.getByTestId('workspace-success')).toContainText('Invitation sent.');

    // Owner opens /t/[slug]/monitoring and inspects live KPIs, audit logs, and permission catalog
    await ownerPage.getByTestId('open-tenant-monitoring-link').click();
    await expect(ownerPage).toHaveURL(new RegExp(`/t/${tenantSlug}/monitoring$`));
    await expect(ownerPage.getByTestId('tenant-monitoring-panel')).toBeVisible();
    await expect(ownerPage.getByTestId('kpi-active-members')).toContainText('1 active');
    await ownerPage.getByTestId('nav-tab-audit').click();
    await expect(ownerPage.getByTestId('tenant-audit-logs-table')).toBeVisible();
    await expect(ownerPage.getByTestId('audit-row-invitation.accepted').first()).toBeVisible();
    await expect(
      ownerPage.getByTestId('audit-row-membership.custom_role_added').first(),
    ).toBeVisible();
    await expect(
      ownerPage.getByTestId('audit-row-membership.custom_role_removed').first(),
    ).toBeVisible();
    await expect(
      ownerPage.getByTestId('audit-row-membership.permanently_deleted').first(),
    ).toBeVisible();
    await ownerPage.getByTestId('nav-tab-catalog').click();
    await expect(ownerPage.getByTestId('permission-catalog-table')).toBeVisible();
  } finally {
    await ownerContext.close();
    await inviteeContext.close();
  }
});
