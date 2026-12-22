import { describe, expect, it } from 'vitest';
import { R2ObjectStorage } from './object-storage-port.js';

const storage = new R2ObjectStorage({
  accountId: 'acc',
  accessKeyId: 'key-id',
  secretAccessKey: 'secret-value',
  bucket: 'shop-images',
  publicBaseUrl: 'https://img.example.com/',
});

describe('R2ObjectStorage', () => {
  describe('happy paths', () => {
    it('presigns a PUT that expires and binds the content type and length', async () => {
      const url = new URL(
        await storage.presignPut({
          key: 'tenants/t/a.jpg',
          contentType: 'image/jpeg',
          bytes: 1024,
          expiresInSeconds: 300,
        }),
      );
      expect(url.origin).toBe('https://acc.r2.cloudflarestorage.com');
      expect(url.pathname).toBe('/shop-images/tenants/t/a.jpg');
      expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
      expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host');
      expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
      expect(url.toString()).not.toContain('secret-value');
    });
  });

  describe('private bucket', () => {
    const privateStorage = new R2ObjectStorage({
      accountId: 'acc',
      accessKeyId: 'key-id',
      secretAccessKey: 'secret-value',
      bucket: 'receipts',
    });

    it('presigns a read that expires', async () => {
      const url = new URL(
        await privateStorage.presignGet({ key: 'receipts/a.pdf', expiresInSeconds: 300 }),
      );
      expect(url.pathname).toBe('/receipts/receipts/a.pdf');
      expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
      expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
      expect(url.toString()).not.toContain('secret-value');
    });

    it('has no public URL', () => {
      expect(() => privateStorage.publicUrl('receipts/a.pdf')).toThrow(/no public URL/);
    });
  });

  describe('edge cases', () => {
    it('joins the public URL with one slash', () => {
      expect(storage.publicUrl('tenants/t/a.jpg')).toBe('https://img.example.com/tenants/t/a.jpg');
    });
  });
});
