import { describe, expect, it } from 'vitest';
import { generateId } from '../../../shared/id.js';
import { detectContentType, parseUploadKey, receiptKey, uploadKey } from './receipts.js';

const bytesOf = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));
const office = { tenantId: generateId(), officeId: generateId() } as const;
const expenseId = generateId();

describe('receipt files', () => {
  describe('happy paths', () => {
    it.each([
      ['image/jpeg', '\xff\xd8\xff\xdb'],
      ['image/png', '\x89PNG\r\n\x1a\n'],
      ['image/webp', 'RIFF\x10\x00\x00\x00WEBP'],
      ['application/pdf', '%PDF-1.4'],
    ])('recognises %s from its first bytes', (type, start) => {
      expect(detectContentType(bytesOf(start))).toBe(type);
    });

    it('reads back the id and type of an upload key', () => {
      const id = generateId();
      const key = uploadKey(office, expenseId, id, 'application/pdf');

      expect(parseUploadKey(key, office, expenseId)).toEqual({
        id,
        contentType: 'application/pdf',
      });
    });
  });

  describe('edge cases', () => {
    it('does not take a RIFF file that is not WebP', () => {
      expect(detectContentType(bytesOf('RIFF\x10\x00\x00\x00WAVE'))).toBeNull();
    });
  });

  describe('error cases', () => {
    it.each(['', 'GIF89a', '<html>', '\xff\xd8'])('accepts nothing for %j', (start) => {
      expect(detectContentType(bytesOf(start))).toBeNull();
    });

    it('refuses a key of another expense, of the kept area or with a longer path', () => {
      const id = generateId();
      const key = uploadKey(office, expenseId, id, 'image/png');

      expect(parseUploadKey(key, office, generateId())).toBeNull();
      expect(
        parseUploadKey(receiptKey(office, expenseId, id, 'image/png'), office, expenseId),
      ).toBeNull();
      expect(parseUploadKey(`${key}/../x.png`, office, expenseId)).toBeNull();
    });
  });
});
