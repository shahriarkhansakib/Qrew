import { beforeEach, describe, expect, it } from 'vitest';
import { ActiveClientOrigins } from './active-client-origins.js';

describe('ActiveClientOrigins', () => {
  let active: Set<string>;
  let lists: number;
  let time: number;
  let origins: ActiveClientOrigins;

  beforeEach(() => {
    active = new Set(['app.client.com']);
    lists = 0;
    time = 1_000_000;
    origins = new ActiveClientOrigins(
      {
        listActiveHostnames: async () => {
          lists += 1;
          return [...active];
        },
        isActiveHostname: async (hostname) => active.has(hostname),
      },
      () => time,
    );
  });

  describe('happy paths', () => {
    it('trusts exactly https://<active host>', async () => {
      expect(await origins.isActiveOrigin('https://app.client.com')).toBe(true);
    });

    it('picks up an address activated elsewhere after the miss interval', async () => {
      expect(await origins.isActiveOrigin('https://new.client.com')).toBe(false);
      active.add('new.client.com');
      time += 10_000;
      expect(await origins.isActiveOrigin('https://new.client.com')).toBe(true);
    });

    it('reloads at once after invalidate', async () => {
      await origins.isActiveOrigin('https://new.client.com');
      active.add('new.client.com');
      origins.invalidate();
      expect(await origins.isActiveOrigin('https://new.client.com')).toBe(true);
    });
  });

  describe('edge cases', () => {
    it('refuses an address removed elsewhere on the very next request', async () => {
      expect(await origins.isActiveOrigin('https://app.client.com')).toBe(true);
      active.delete('app.client.com');
      expect(await origins.isActiveOrigin('https://app.client.com')).toBe(false);
    });

    it('does not reload for every unknown origin', async () => {
      for (const host of ['a.example', 'b.example', 'c.example']) {
        await origins.isActiveOrigin(`https://${host}`);
      }
      expect(lists).toBe(1);
    });
  });

  describe('error cases', () => {
    it.each([
      'http://app.client.com',
      'https://app.client.com:8443',
      'https://app.client.com/path',
      'https://sub.app.client.com',
      'https://app.client.com.evil.example',
      'null',
      '',
    ])('refuses %s', async (origin) => {
      expect(await origins.isActiveOrigin(origin)).toBe(false);
    });

    it('does not remember a failed reload', async () => {
      let fail = true;
      const flaky = new ActiveClientOrigins({
        listActiveHostnames: async () => {
          if (fail) throw new Error('database down');
          return ['app.client.com'];
        },
        isActiveHostname: async () => true,
      });
      await expect(flaky.isActiveOrigin('https://app.client.com')).rejects.toThrow('database down');
      fail = false;
      expect(await flaky.isActiveOrigin('https://app.client.com')).toBe(true);
    });
  });
});
