import { describe, expect, it, vi } from 'vitest';
import { createDatabase } from './client.js';

// A pool connects on first query, so none of these need a server.
const URL = 'postgresql://user:pass@localhost:1/db';

describe('createDatabase idle connection errors', () => {
  describe('happy', () => {
    it('hands the error to the listener', async () => {
      const onIdleError = vi.fn();
      const { pool } = createDatabase(URL, onIdleError);
      const error = new Error('terminated');

      pool.emit('error', error);

      expect(onIdleError).toHaveBeenCalledWith(error);
      await pool.end();
    });
  });

  describe('edge', () => {
    it('does not throw when no listener is given', async () => {
      const { pool } = createDatabase(URL);
      expect(() => pool.emit('error', new Error('terminated'))).not.toThrow();
      await pool.end();
    });
  });
});
