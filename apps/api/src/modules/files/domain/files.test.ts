import { describe, expect, it } from 'vitest';
import { ConflictError, ValidationError } from '../../../shared/errors.js';
import {
  assertFileArchivable,
  assertFileOpen,
  assertRequiredFieldsFilled,
  assertTransitionAllowed,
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
