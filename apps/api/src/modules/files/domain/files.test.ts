import { describe, expect, it } from 'vitest';
import {
  type AppError,
  ConflictError,
  type NotFoundError,
  ValidationError,
} from '../../../shared/errors.js';
import {
  assertFileArchivable,
  assertFileLinkValid,
  assertFileOpen,
  assertRequiredFieldsFilled,
  assertTransitionAllowed,
  type FileLookupPort,
  type FileRecord,
  findMissingRequiredFields,
  isFieldValueFilled,
} from './files.js';

describe('Files domain rules', () => {
  describe('happy paths', () => {
    it('treats non-empty values, false, and 0 as filled', () => {
      expect(isFieldValueFilled('abc')).toBe(true);
      expect(isFieldValueFilled(0)).toBe(true);
      expect(isFieldValueFilled(false)).toBe(true);
      expect(isFieldValueFilled(['opt-1'])).toBe(true);
    });

    it('passes required field check when all required fields are filled', () => {
      expect(() =>
        assertRequiredFieldsFilled(
          { tracking_no: 'TRK-1', verified: false },
          ['tracking_no', 'verified'],
          [
            { key: 'tracking_no', label: 'Tracking Number' },
            { key: 'verified', label: 'Verified' },
          ],
        ),
      ).not.toThrow();
    });

    it('allows configured stage transition', () => {
      expect(() =>
        assertTransitionAllowed('stage-1', 'stage-2', [
          { fromStageId: 'stage-1', toStageId: 'stage-2' },
        ]),
      ).not.toThrow();
    });

    it('allows operations on open unarchived files and archiving completed/cancelled files', () => {
      expect(() => assertFileOpen({ lifecycle: 'open', archivedAt: null })).not.toThrow();
      expect(() =>
        assertFileArchivable({ lifecycle: 'completed', archivedAt: null }),
      ).not.toThrow();
      expect(() =>
        assertFileArchivable({ lifecycle: 'cancelled', archivedAt: null }),
      ).not.toThrow();
    });
  });

  describe('edge cases', () => {
    it('treats missing, null, whitespace strings, and empty arrays as unfilled', () => {
      expect(isFieldValueFilled(undefined)).toBe(false);
      expect(isFieldValueFilled(null)).toBe(false);
      expect(isFieldValueFilled('   ')).toBe(false);
      expect(isFieldValueFilled([])).toBe(false);
    });

    it('ignores optional fields not listed in requiredFieldKeys', () => {
      const missing = findMissingRequiredFields(
        { notes: '' },
        ['tracking_no'],
        [
          { key: 'tracking_no', label: 'Tracking Number' },
          { key: 'notes', label: 'Notes' },
        ],
      );
      expect(missing).toEqual([{ key: 'tracking_no', label: 'Tracking Number' }]);
    });
  });

  describe('error cases', () => {
    it('throws ValidationError naming missing required fields', () => {
      let caught: unknown;
      try {
        assertRequiredFieldsFilled(
          { tracking_no: '   ' },
          ['tracking_no', 'approval_code'],
          [
            { key: 'tracking_no', label: 'Tracking Number' },
            { key: 'approval_code', label: 'Approval Code' },
          ],
        );
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ValidationError);
      const err = caught as ValidationError;
      expect(err.code).toBe('VALIDATION_ERROR');
      expect(err.message).toContain('tracking_no');
      expect(err.message).toContain('approval_code');
      expect(err.details?.map((d) => d.field)).toEqual(['tracking_no', 'approval_code']);
    });

    it('throws ConflictError for disallowed or self transitions', () => {
      expect(() =>
        assertTransitionAllowed('stage-1', 'stage-3', [
          { fromStageId: 'stage-1', toStageId: 'stage-2' },
        ]),
      ).toThrowError(ConflictError);

      expect(() =>
        assertTransitionAllowed('stage-1', 'stage-1', [
          { fromStageId: 'stage-1', toStageId: 'stage-2' },
        ]),
      ).toThrowError(ConflictError);
    });

    it('throws ConflictError when modifying completed, cancelled, or archived files', () => {
      expect(() => assertFileOpen({ lifecycle: 'completed', archivedAt: null })).toThrowError(
        ConflictError,
      );
      expect(() => assertFileOpen({ lifecycle: 'cancelled', archivedAt: null })).toThrowError(
        ConflictError,
      );
      expect(() => assertFileOpen({ lifecycle: 'open', archivedAt: new Date() })).toThrowError(
        ConflictError,
      );
    });

    it('throws ConflictError when archiving an open or already archived file', () => {
      expect(() => assertFileArchivable({ lifecycle: 'open', archivedAt: null })).toThrowError(
        ConflictError,
      );
      expect(() =>
        assertFileArchivable({ lifecycle: 'completed', archivedAt: new Date() }),
      ).toThrowError(ConflictError);
    });
  });
});

function fakeFile(clientId: string | null): FileRecord {
  const now = new Date();
  return {
    id: 'file-1',
    tenantId: 't-1',
    officeId: 'o-1',
    number: 1,
    displayNumber: 'FILE-0001',
    title: 'Test File',
    clientId,
    clientName: clientId ? 'Client' : null,
    stageId: 'stage-1',
    stageName: 'Intake',
    lifecycle: 'open',
    fields: {},
    createdBy: null,
    completedAt: null,
    cancelledAt: null,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

describe('assertFileLinkValid', () => {
  const office = { tenantId: 't-1', officeId: 'o-1' };

  describe('happy paths', () => {
    it('returns the file when it exists in the office and matches expectedClientId', async () => {
      const lookup: FileLookupPort = { findFile: async () => fakeFile('client-1') };
      const file = await assertFileLinkValid(lookup, office, {
        fileId: 'file-1',
        expectedClientId: 'client-1',
      });
      expect(file.id).toBe('file-1');
    });
  });

  describe('edge cases', () => {
    it('allows any office file when expectedClientId is omitted or null', async () => {
      const lookup: FileLookupPort = { findFile: async () => fakeFile('client-1') };
      const file = await assertFileLinkValid(lookup, office, {
        fileId: 'file-1',
        expectedClientId: null,
      });
      expect(file.clientId).toBe('client-1');
    });
  });

  describe('error cases', () => {
    it('throws 404 FILE_NOT_FOUND when file is missing or in another office', async () => {
      const lookup: FileLookupPort = { findFile: async () => null };
      await expect(
        assertFileLinkValid(lookup, office, { fileId: 'missing' }),
      ).rejects.toMatchObject({
        statusCode: 404,
        code: 'FILE_NOT_FOUND',
      } satisfies Partial<NotFoundError>);
    });

    it('throws 422 FILE_CLIENT_MISMATCH when expectedClientId differs or file has no client', async () => {
      const otherClient: FileLookupPort = { findFile: async () => fakeFile('client-2') };
      await expect(
        assertFileLinkValid(otherClient, office, {
          fileId: 'file-1',
          expectedClientId: 'client-1',
        }),
      ).rejects.toMatchObject({
        statusCode: 422,
        code: 'FILE_CLIENT_MISMATCH',
      } satisfies Partial<AppError>);

      const noClient: FileLookupPort = { findFile: async () => fakeFile(null) };
      await expect(
        assertFileLinkValid(noClient, office, {
          fileId: 'file-1',
          expectedClientId: 'client-1',
        }),
      ).rejects.toMatchObject({
        statusCode: 422,
        code: 'FILE_CLIENT_MISMATCH',
      } satisfies Partial<AppError>);
    });
  });
});
