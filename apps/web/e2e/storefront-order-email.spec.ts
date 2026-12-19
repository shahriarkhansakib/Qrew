import { execSync } from 'node:child_process';
import path from 'node:path';
import { expect, test } from '@playwright/test';

const MAILPIT_API_URL = process.env.MAILPIT_API_URL ?? 'http://localhost:8029';
const WEB_PUBLIC_ORIGIN = process.env.WEB_PUBLIC_ORIGIN ?? 'http://localhost:3000';
const API_INTERNAL_URL = process.env.API_INTERNAL_URL ?? 'http://localhost:8787';
const REPO_ROOT = path.resolve(process.cwd(), '../..');

interface MailpitMessageSummary {
  ID: string;
  Subject: string;
  To: Array<{ Address: string }>;
}

interface MailpitMessageDetail {
  ID: string;
  Subject: string;
  Text: string;
  HTML: string;
}

async function waitForMailpitEmail(
  recipient: string,
  subjectPart: string,
): Promise<MailpitMessageDetail> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const listRes = await fetch(`${MAILPIT_API_URL}/api/v1/messages?limit=50`);
    if (listRes.ok) {
      const listData = (await listRes.json()) as { messages?: MailpitMessageSummary[] };
      const match = listData.messages?.find(
        (m) =>
          m.Subject.includes(subjectPart) &&
          m.To?.some((to) => to.Address.toLowerCase() === recipient.toLowerCase()),
      );
      if (match) {
        const detailRes = await fetch(`${MAILPIT_API_URL}/api/v1/message/${match.ID}`);
        if (detailRes.ok) {
          return (await detailRes.json()) as MailpitMessageDetail;
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`Timed out waiting for email "${subjectPart}" to ${recipient}`);
}

test('web order produces one Mailpit email with the admin link', async ({ request }) => {
  const unique = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const ownerEmail = `shop-owner-${unique}@example.com`;
  const password = 'ShopOwnerPassword#2026!';
  const tenantSlug = `e2e-shop-${unique}`;
  const officeSlug = 'main-office';

  const signUpRes = await request.post('/api/auth/sign-up/email', {
    headers: { origin: WEB_PUBLIC_ORIGIN },
    data: { name: 'Shop Owner', email: ownerEmail, password },
  });
  expect(signUpRes.ok()).toBe(true);

  const verifyMail = await waitForMailpitEmail(ownerEmail, 'Verify');
  const verifyUrlMatch = (verifyMail.Text || verifyMail.HTML).match(/https?:\/\/[^\s"'<>]+/);
  expect(verifyUrlMatch?.[0]).toBeTruthy();
  const verifyRes = await request.get(verifyUrlMatch?.[0] as string);
  expect(verifyRes.ok()).toBe(true);

  const signInRes = await request.post('/api/auth/sign-in/email', {
    headers: { origin: WEB_PUBLIC_ORIGIN },
    data: { email: ownerEmail, password },
  });
  expect(signInRes.ok()).toBe(true);

  execSync(
    `pnpm --filter @qrew/api onboard --tenant-name "Shop ${unique}" --tenant-slug ${tenantSlug} --office-name "Main Office" --office-slug ${officeSlug} --currency BDT --owner-email ${ownerEmail} --owner-name "Shop Owner" --template ecommerce-basic`,
    { cwd: REPO_ROOT, encoding: 'utf8' },
  );
  const accessRes = await request.get('/api/v1/me/access');
  expect(accessRes.ok()).toBe(true);
  const access = (await accessRes.json()) as {
    entitlements: Array<{ tenantId: string; officeId: string }>;
  };
  const entitlement = access.entitlements[0];
  expect(entitlement?.tenantId).toBeTruthy();
  expect(entitlement?.officeId).toBeTruthy();
  const tenant = { id: entitlement?.tenantId as string };
  const office = { id: entitlement?.officeId as string };

  const productRes = await request.post(
    `/api/v1/tenants/${tenant.id}/offices/${office.id}/commerce/products`,
    {
      headers: { origin: WEB_PUBLIC_ORIGIN },
      data: {
        name: 'Linen Shirt',
        optionNames: ['Size'],
        fields: {},
        variants: [
          {
            sku: `LINEN-${unique}`,
            options: { Size: 'L' },
            priceMinor: 150000,
            initialStock: 10,
            lowStockThreshold: 2,
            fields: {},
          },
        ],
      },
    },
  );
  expect(productRes.status()).toBe(201);
  const product = (await productRes.json()) as { variants: Array<{ id: string }> };
  const variantId = product.variants[0]?.id as string;

  const cliOutput = execSync(
    `pnpm --filter @qrew/api exec tsx src/cli/storefront-channel.ts create --tenant-slug ${tenantSlug} --office-slug ${officeSlug} --name "Web Store" --origin "${WEB_PUBLIC_ORIGIN}"`,
    { cwd: REPO_ROOT, encoding: 'utf8' },
  );
  const cliJson = JSON.parse(cliOutput) as {
    ok: boolean;
    channels: Array<{ publishableKey: string }>;
  };
  expect(cliJson.ok).toBe(true);
  const publishableKey = cliJson.channels[0]?.publishableKey as string;

  const checkoutRes = await request.post(`${API_INTERNAL_URL}/api/storefront/v1/checkout`, {
    headers: {
      origin: WEB_PUBLIC_ORIGIN,
      'x-qrew-storefront-key': publishableKey,
      'idempotency-key': `e2e-web-${unique}`,
    },
    data: {
      customer: { name: 'Karim Uddin', phone: '01711998877' },
      address: 'Flat 3B, Gulshan 2',
      district: 'Dhaka',
      lines: [{ variantId, quantity: 2 }],
      turnstileToken: 'e2e-token',
    },
  });
  expect(checkoutRes.status()).toBe(201);
  const checkout = (await checkoutRes.json()) as { orderNumber: number };

  const orderMail = await waitForMailpitEmail(ownerEmail, `New web order #${checkout.orderNumber}`);
  expect(orderMail.Text).toContain('2 items');
  expect(orderMail.Text).toContain('Dhaka');
  expect(orderMail.Text).toContain(`/office/${tenantSlug}/${officeSlug}/orders`);
  expect(orderMail.Text).not.toContain('01711998877');
  expect(orderMail.Text).not.toContain('Flat 3B');
});
