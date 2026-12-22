import { afterEach, describe, expect, it, vi } from 'vitest';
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
    afterEach(() => {
      vi.unstubAllGlobals();
    });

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

    it('copies with the given content type only, and reads just the start', async () => {
      const calls: Request[] = [];
      vi.stubGlobal('fetch', async (input: Request) => {
        calls.push(input);
        return input.method === 'PUT'
          ? new Response('<CopyObjectResult></CopyObjectResult>')
          : new Response('%PDF-', { status: 206 });
      });

      await privateStorage.copy('uploads/a.pdf', 'receipts/b.pdf', 'application/pdf');
      const start = await privateStorage.readStart('receipts/b.pdf', 5);

      expect(calls[0]?.headers.get('x-amz-copy-source')).toBe('/receipts/uploads/a.pdf');
      expect(calls[0]?.headers.get('x-amz-metadata-directive')).toBe('REPLACE');
      expect(calls[0]?.headers.get('content-type')).toBe('application/pdf');
      expect(calls[1]?.headers.get('range')).toBe('bytes=0-4');
      expect(start).toHaveLength(5);
    });

    it('fails a copy that answers 200 with an error', async () => {
      vi.stubGlobal('fetch', async () => new Response('<Error></Error>'));

      await expect(privateStorage.copy('a', 'b', 'image/png')).rejects.toThrow(/copy failed/);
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
