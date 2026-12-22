import {
  ListStorefrontProductsQuerySchema,
  StorefrontCheckoutRequestSchema,
  StorefrontPhoneSchema,
  StorefrontProductDtoSchema,
} from '@qrew/contracts';
import { describe, expect, it, vi } from 'vitest';
import { loadTemplate } from '../../../cli/onboarding/template.js';
import type { AppLogger } from '../../../shared/logger.js';
import { FixedWindowRateLimiter } from '../../../shared/rate-limiter.js';
import { CloudflareTurnstileVerifier } from '../infrastructure/turnstile-verifier.js';
import { parseOrigin } from './storefront.js';

const ID = '01980000-0000-7000-8000-000000000000';
const logger = { error: vi.fn() } as unknown as AppLogger;
const request = {
  customer: { name: 'Karim', phone: '01712345678' },
  address: 'House 1, Road 2',
  district: 'Dhaka',
  lines: [{ variantId: ID, quantity: 1 }],
};

describe('Storefront rules and contracts', () => {
  describe('happy paths', () => {
    it('keeps a Bangladesh mobile number in its local form', () => {
      for (const phone of ['01712345678', '+880 1712-345678', '8801712345678']) {
        expect(StorefrontPhoneSchema.parse(phone)).toBe('01712345678');
      }
    });

    it('accepts exact https origins and local http ones', () => {
      for (const origin of ['https://shop.example.com', 'http://localhost:8080']) {
        expect(parseOrigin(origin)).toBe(origin);
      }
    });

    it('fills the defaults of a checkout and a product query', () => {
      expect(StorefrontCheckoutRequestSchema.parse(request).note).toBeNull();
      expect(ListStorefrontProductsQuerySchema.parse({})).toEqual({ limit: 24 });
    });

    it('verifies a Turnstile token with Cloudflare', async () => {
      const send = vi.fn(async () => Response.json({ success: true }));
      const verifier = new CloudflareTurnstileVerifier(
        { secretKey: 'secret', required: true, logger },
        send,
      );
      expect(await verifier.verify('token', '203.0.113.1')).toBe(true);
      expect(send).toHaveBeenCalledOnce();
    });

    it('marks category and description public in the shop template', async () => {
      const { fields } = await loadTemplate('ecommerce-basic');
      expect(fields.filter((field) => field.public).map((field) => field.key)).toEqual([
        'category',
        'description',
      ]);
    });
  });

  describe('edge cases', () => {
    it('drops anything a product DTO does not name', () => {
      const parsed = StorefrontProductDtoSchema.parse({
        id: ID,
        name: 'Shirt',
        fields: {},
        optionNames: [],
        images: [],
        variants: [
          { id: ID, options: {}, priceMinor: 1, currency: 'BDT', available: true, stockOnHand: 4 },
        ],
      });
      expect(parsed.variants[0]).not.toHaveProperty('stockOnHand');
    });

    it('starts a new allowance when the window ends', () => {
      let now = 0;
      const limiter = new FixedWindowRateLimiter(() => now);
      expect([limiter.hit('a', 1, 1000), limiter.hit('a', 1, 1000)]).toEqual([0, 1]);
      expect(limiter.hit('b', 1, 1000)).toBe(0);
      now = 1000;
      expect(limiter.hit('a', 1, 1000)).toBe(0);
    });

    it('accepts checkouts without a secret only where one is not required', async () => {
      const verifier = (required: boolean) => new CloudflareTurnstileVerifier({ required, logger });
      expect(await verifier(false).verify(undefined, undefined)).toBe(true);
      expect(await verifier(true).verify('token', undefined)).toBe(false);
    });
  });

  describe('error cases', () => {
    it('refuses other numbers, origins and request properties', () => {
      for (const phone of ['12345', '01212345678', '+14155550100']) {
        expect(StorefrontPhoneSchema.safeParse(phone).success).toBe(false);
      }
      for (const origin of ['https://a.com/', 'http://a.com', 'https://A.com', 'a.com']) {
        expect(() => parseOrigin(origin)).toThrow();
      }
      expect(StorefrontCheckoutRequestSchema.safeParse({ ...request, totalMinor: 1 }).success).toBe(
        false,
      );
    });

    it('refuses when Turnstile says no, is unreachable, or has no token', async () => {
      const answers = [
        async () => Response.json({ success: false }),
        async () => Promise.reject(new Error('offline')),
      ];
      for (const send of answers) {
        const verifier = new CloudflareTurnstileVerifier(
          { secretKey: 'secret', required: true, logger },
          send,
        );
        expect(await verifier.verify('token', undefined)).toBe(false);
        expect(await verifier.verify(undefined, undefined)).toBe(false);
      }
    });
  });
});
