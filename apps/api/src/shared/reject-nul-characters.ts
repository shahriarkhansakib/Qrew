import { createMiddleware } from 'hono/factory';
import { type ErrorDetail, ValidationError } from './errors.js';

/**
 * PostgreSQL cannot store U+0000 in `text` or `jsonb`, but Zod accepts it, so it would surface
 * as a 500. Checking the raw request covers every route, including Better Auth's `/api/auth/*`.
 *
 * Not checked: multipart bodies and request headers.
 */
const NUL = '\u0000';
/** A hostile body can hold the character thousands of times; name only the first few. */
const MAX_DETAILS = 10;
const JSON_CONTENT_TYPE = /^application\/([a-z0-9.+-]*\+)?json/i;
const FORM_CONTENT_TYPE = /^application\/x-www-form-urlencoded/i;

const detail = (field: string): ErrorDetail => ({
  // A field name can carry the character itself.
  field: field.replaceAll(NUL, ''),
  message: 'Must not contain NUL characters',
  code: 'invalid_format',
});

function paramsDetails(params: URLSearchParams): ErrorDetail[] {
  return [...params]
    .filter(([key, value]) => key.includes(NUL) || value.includes(NUL))
    .map(([key]) => detail(key));
}

/** Walks keys and values with an explicit stack, so deep nesting cannot overflow. */
function jsonDetails(root: unknown): ErrorDetail[] {
  const details: ErrorDetail[] = [];
  const pending: [path: string, value: unknown][] = [['', root]];

  for (let next = pending.pop(); next && details.length < MAX_DETAILS; next = pending.pop()) {
    const [path, value] = next;
    if (typeof value === 'string') {
      if (value.includes(NUL)) details.push(detail(path));
    } else if (typeof value === 'object' && value !== null) {
      for (const [key, child] of Object.entries(value).reverse()) {
        const childPath = path ? `${path}.${key}` : key;
        if (key.includes(NUL)) details.push(detail(childPath));
        pending.push([childPath, child]);
      }
    }
  }
  return details;
}

/** Reads a clone, so the handlers that follow can still read the body. */
async function bodyDetails(request: Request): Promise<ErrorDetail[]> {
  const contentType = request.headers.get('content-type') ?? '';
  const isJson = JSON_CONTENT_TYPE.test(contentType);
  if (!request.body || !(isJson || FORM_CONTENT_TYPE.test(contentType))) return [];

  const text = await request.clone().text();
  if (!isJson) return paramsDetails(new URLSearchParams(text));

  // JSON can only spell the character as this escape; most bodies skip the second parse.
  if (!text.includes('\\u0000')) return [];
  try {
    return jsonDetails(JSON.parse(text));
  } catch {
    // Malformed JSON is reported by whatever parses the body next.
    return [];
  }
}

export const rejectNulCharacters = createMiddleware(async (c, next) => {
  const details: ErrorDetail[] = [];

  // The URL is percent-encoded, so a NUL in the path or the query string reads as `%00`.
  if (c.req.url.includes('%00')) {
    const query = paramsDetails(new URL(c.req.url).searchParams);
    details.push(...(query.length > 0 ? query : [detail('path')]));
  }
  details.push(...(await bodyDetails(c.req.raw)));

  if (details.length > 0) {
    throw new ValidationError('Request validation failed', details.slice(0, MAX_DETAILS));
  }
  await next();
});
