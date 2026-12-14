# Connecting a shop website (Storefront API)

For the developer of a shop's own website. The site shows the catalogue and takes **guest cash-on-delivery orders**, which land in the Orders of one Qrew office. There are no shopper accounts, online payments or courier booking.

- **Base URL:** `https://<api service>.onrender.com/api/storefront/v1`. Call the API directly, not through the admin app's domain.
- **Call it from the browser.** Every request must carry an `Origin` header that the channel allows, so server-side rendering and scripts without that header get `403`.
- **No cookies.** Send no credentials.

## 1. Get a key

A Qrew operator creates a channel: one office plus the website's exact origins (`https://shop.example.com`, no path or trailing slash). Add every address the site is served from, such as `www` and preview domains.

```bash
pnpm --filter @qrew/api exec tsx src/cli/storefront-channel.ts create --tenant-slug test-shop --office-slug main --name "Shop website" --origin https://shop.example.com [--dry-run]
```

The other commands are `list`, `add-origin --id <id> --origin <origin>`, `remove-origin` (same flags), `rotate-key --id <id>`, `disable --id <id>` and `enable --id <id>` (reopens with the same key). Against production, run them as in [Deploying, section 4](deployment.md#4-first-admin-and-first-shop-from-your-computer).

The key (`pk_live_…`) is public: it may sit in the site's source. It only reads the public catalogue and places orders, and only from the allowed origins. A program that is not a browser can fake an origin, which is why checkout also has a human check and rate limits.

You also need the **Turnstile site key**. Qrew must add the site's hostname to that Cloudflare widget.

## 2. Endpoints

Send `X-Qrew-Storefront-Key` on every request.

| Request | Answer |
| --- | --- |
| `GET /catalog` | `storeName`, `currency`, `categories` |
| `GET /catalog/products?category=&q=&cursor=&limit=` | `items` (newest first) and `nextCursor`. `limit` is 1 to 50, default 24; `q` matches the name |
| `GET /catalog/products/{productId}` | one product |
| `POST /checkout` with an `Idempotency-Key` header | `201` with `orderNumber`, `status`, `totalMinor`, `currency` |

Prices are integers in **minor units** (`25000` is ৳250.00). `available` says whether a variant can be ordered; stock counts are never sent. `images` is in the shop's chosen order and empty for a product without images; a `variantId` marks an image of one variant.

**Idempotency:** make one key per order attempt (`crypto.randomUUID()`) and reuse it when retrying the same cart and details. A retry returns the same order. Changing anything needs a new key.

**Turnstile:** a token works once. After any failed checkout, reset the widget and send the new token.

**Quantity:** at most 20 of one variant per order.

**Delivery fee:** web orders have none yet, so `totalMinor` is the sum of the lines. Say on the site how delivery is charged.

## 3. Client

Copy this into the site as `qrew-storefront.ts`. The types mirror `packages/contracts/src/storefront.ts`.

```ts
export interface Catalog {
  storeName: string;
  currency: string;
  categories: string[];
}

export interface Variant {
  id: string;
  options: Record<string, string>;
  priceMinor: number;
  currency: string;
  available: boolean;
}

export interface Product {
  id: string;
  name: string;
  /** Public fields, such as `category` and `description`. */
  fields: Record<string, string | number | boolean | string[]>;
  optionNames: string[];
  images: { url: string; alt: string | null; variantId: string | null }[];
  variants: Variant[];
}

export interface CheckoutInput {
  customer: { name: string; phone: string };
  address: string;
  district: string;
  note?: string;
  /** 1 to 50 lines, at most 20 of one variant. */
  lines: { variantId: string; quantity: number }[];
  turnstileToken: string;
}

export interface Order {
  orderNumber: number;
  status: 'pending' | 'confirmed' | 'shipped' | 'delivered' | 'cancelled';
  totalMinor: number;
  currency: string;
}

export class StorefrontError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: { field?: string; message: string }[] = [],
  ) {
    super(message);
  }
}

export function createStorefront(baseUrl: string, key: string) {
  async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await fetch(`${baseUrl}${path}`, {
      ...init,
      credentials: 'omit',
      headers: { ...init.headers, 'X-Qrew-Storefront-Key': key },
    });
    const body = await response.json();
    if (!response.ok) {
      const { code, message, details } = body.error;
      throw new StorefrontError(response.status, code, message, details);
    }
    return body as T;
  }

  return {
    catalog: () => call<Catalog>('/catalog'),
    products: (query: { category?: string; q?: string; cursor?: string; limit?: number } = {}) => {
      const params = new URLSearchParams();
      for (const [name, value] of Object.entries(query)) {
        if (value !== undefined && value !== '') params.set(name, String(value));
      }
      return call<{ items: Product[]; nextCursor: string | null }>(`/catalog/products?${params}`);
    },
    product: (id: string) => call<Product>(`/catalog/products/${encodeURIComponent(id)}`),
    checkout: (input: CheckoutInput, idempotencyKey: string) =>
      call<Order>('/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(input),
      }),
  };
}

export const formatPrice = (minor: number, currency: string) =>
  new Intl.NumberFormat('en-BD', { style: 'currency', currency }).format(minor / 100);
```

## 4. Turnstile widget

```html
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
<div class="cf-turnstile" data-sitekey="<site key>"></div>
```

Inside a form, the widget adds a `cf-turnstile-response` field: send its value as `turnstileToken`. After a failed checkout call `turnstile.reset()`. In a single-page app, render it with `turnstile.render(element, { sitekey, callback })` once the checkout form is on screen.

## 5. Staff login

Staff do not sign in on the shop website. Link to the admin app:

```html
<a href="https://<client app domain>/t/<tenant slug>/sign-in">Staff login</a>
```

## Errors

Every error is `{ "error": { "code", "message", "details"?, "requestId" } }`.

| Status | Code | Meaning |
| --- | --- | --- |
| 401 | `STOREFRONT_KEY_INVALID` | Missing, unknown, rotated or disabled key, or the store is closed |
| 403 | `STOREFRONT_ORIGIN_FORBIDDEN` | This origin is not allowed for the key. The browser reports it as a CORS failure |
| 403 | `MODULE_NOT_ENABLED` | The store is not selling |
| 400 | `TURNSTILE_FAILED` | Human check failed, missing or already used |
| 404 | `PRODUCT_NOT_FOUND`, `VARIANT_NOT_FOUND` | Not sold by this store: refresh the cart |
| 400 | `MALFORMED_REQUEST` | The body is not valid JSON |
| 409 | `INSUFFICIENT_STOCK` | `details` names each short line (`lines.0.quantity`) and variant |
| 409 | `RECORD_ARCHIVED` | A variant in the cart is no longer sold |
| 409 | `IDEMPOTENCY_KEY_REUSED` | The key was used for a different cart |
| 413 | `PAYLOAD_TOO_LARGE` | Request body too large |
| 422 | `VALIDATION_ERROR` | `details` names the fields. Phones are Bangladesh mobiles (`01XXXXXXXXX`, `+880…`) |
| 429 | `RATE_LIMITED` | Wait `Retry-After` seconds |

**Limits per minute:** 60 checkouts and 1200 catalogue requests per visitor address; 120 checkouts that passed the human check and 6000 catalogue requests per key.
