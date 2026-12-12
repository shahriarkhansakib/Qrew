import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { AppError } from './errors.js';
import { rejectNulCharacters } from './reject-nul-characters.js';

const NUL = '\u0000';

const app = new Hono()
  .use(rejectNulCharacters)
  .all('/*', async (c) => c.text(await c.req.text()))
  .onError((err, c) =>
    err instanceof AppError
      ? c.json({ code: err.code, details: err.details }, err.statusCode as 422)
      : c.json({}, 500),
  );

const post = (body: string, contentType = 'application/json', path = '/') =>
  app.request(path, { method: 'POST', headers: { 'content-type': contentType }, body });

async function rejectedFields(res: Response): Promise<string[]> {
  const error = (await res.json()) as { code: string; details: { field: string }[] };
  expect({ status: res.status, code: error.code }).toEqual({
    status: 422,
    code: 'VALIDATION_ERROR',
  });
  return error.details.map(({ field }) => field);
}

describe('rejectNulCharacters', () => {
  // Happy
  it('passes a body through for the handler to read', async () => {
    const body = JSON.stringify({ name: 'Rahim', tags: ['a'], count: 0, gone: null });
    const res = await post(body);
    expect({ status: res.status, body: await res.text() }).toEqual({ status: 200, body });
  });

  // Edge
  it('accepts text that only spells out the escape', async () => {
    expect((await post(JSON.stringify({ name: '\\u0000' }))).status).toBe(200);
    expect((await app.request('/?search=%2500')).status).toBe(200);
  });

  it('leaves malformed JSON to the body parser', async () => {
    expect((await post('{"name":"\\u0000"')).status).toBe(200);
  });

  it('walks deeply nested JSON', async () => {
    const depth = 50_000;
    const res = await post(`${'['.repeat(depth)}"\\u0000"${']'.repeat(depth)}`);
    expect(res.status).toBe(422);
  });

  it('names only the first few of many, however deep they sit', async () => {
    const depth = 20_000;
    const many = Array(20_000).fill('"\\u0000"').join(',');
    const res = await post(`${'['.repeat(depth)}${many}${']'.repeat(depth)}`);
    expect(await rejectedFields(res)).toHaveLength(10);
  });

  // Error
  it('names every JSON field that holds the character, keys included', async () => {
    const res = await post(
      JSON.stringify({
        name: `a${NUL}`,
        fields: { note: NUL, colours: ['red', NUL] },
        [`k${NUL}`]: 1,
      }),
    );
    expect(await rejectedFields(res)).toEqual(['k', 'name', 'fields.note', 'fields.colours.1']);
  });

  it('checks a `+json` content type and a bare string body', async () => {
    const res = await post(JSON.stringify(NUL), 'Application/Merge-Patch+JSON; charset=utf-8');
    expect(await rejectedFields(res)).toEqual(['']);
  });

  it('checks form bodies', async () => {
    const res = await post('email=a%00&password=b', 'application/x-www-form-urlencoded');
    expect(await rejectedFields(res)).toEqual(['email']);
  });

  it('checks query names, query values and the path', async () => {
    expect(await rejectedFields(await app.request('/?page=1&search=%00'))).toEqual(['search']);
    expect(await rejectedFields(await app.request('/?a%00=1'))).toEqual(['a']);
    expect(await rejectedFields(await app.request('/things/%00'))).toEqual(['path']);
  });
});
