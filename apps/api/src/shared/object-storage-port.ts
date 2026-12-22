import { AwsClient } from 'aws4fetch';
import type { AppEnv } from './env.js';

export interface StoredObject {
  readonly contentType: string;
  readonly bytes: number;
}

export interface PresignPutInput {
  readonly key: string;
  readonly contentType: string;
  readonly bytes: number;
  readonly expiresInSeconds: number;
}

/** Object storage the browser uploads to directly; file bytes never pass through the API. */
export interface DirectUploadStorage {
  /** A URL that accepts one `PUT` of exactly this content type and length until it expires. */
  presignPut(input: PresignPutInput): Promise<string>;
  /** `null` when nothing is stored under the key. */
  head(key: string): Promise<StoredObject | null>;
  /** Deleting a missing object succeeds. */
  delete(key: string): Promise<void>;
}

/** A bucket anyone can read by URL: product images. */
export interface ObjectStoragePort extends DirectUploadStorage {
  publicUrl(key: string): string;
}

export interface PresignGetInput {
  readonly key: string;
  readonly expiresInSeconds: number;
}

/** A bucket with no public access: a file is read only through a short-lived signed URL. */
export interface PrivateObjectStoragePort extends DirectUploadStorage {
  /** A URL that reads this one object until it expires. */
  presignGet(input: PresignGetInput): Promise<string>;
  /** The first `length` bytes, for checking what a file really is. `null` when missing. */
  readStart(key: string, length: number): Promise<Uint8Array | null>;
  /**
   * Server-side copy inside the bucket; fails when the source is missing. The copy carries this
   * content type and none of the headers the uploader may have set.
   */
  copy(fromKey: string, toKey: string, contentType: string): Promise<void>;
}

export interface R2Config {
  readonly accountId: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly bucket: string;
  /** Unset for a private bucket. */
  readonly publicBaseUrl?: string;
}

/** Upper bound for one call to R2 from the API. */
const REQUEST_TIMEOUT_MS = 10_000;

const joinUrl = (base: string, key: string) => `${base.replace(/\/+$/, '')}/${key}`;

/** Cloudflare R2 over its S3 API. Keys must be URL-safe; the API builds every one it uses. */
export class R2ObjectStorage implements ObjectStoragePort, PrivateObjectStoragePort {
  private readonly client: AwsClient;
  private readonly bucketUrl: string;

  constructor(private readonly config: R2Config) {
    this.client = new AwsClient({
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      service: 's3',
      region: 'auto',
      retries: 2,
    });
    this.bucketUrl = `https://${config.accountId}.r2.cloudflarestorage.com/${config.bucket}`;
  }

  async presignPut({ key, contentType, bytes, expiresInSeconds }: PresignPutInput) {
    const url = new URL(joinUrl(this.bucketUrl, key));
    url.searchParams.set('X-Amz-Expires', String(expiresInSeconds));
    const signed = await this.client.sign(url.toString(), {
      method: 'PUT',
      headers: { 'content-type': contentType, 'content-length': String(bytes) },
      // `allHeaders` puts type and length in the signature, so R2 refuses any other file.
      aws: { signQuery: true, allHeaders: true },
    });
    return signed.url;
  }

  async head(key: string): Promise<StoredObject | null> {
    const response = await this.request('HEAD', key);
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      throw new Error(`Object storage HEAD failed with status ${response.status}`);
    }
    return {
      contentType: response.headers.get('content-type') ?? '',
      bytes: Number(response.headers.get('content-length') ?? Number.NaN),
    };
  }

  async delete(key: string): Promise<void> {
    const response = await this.request('DELETE', key);
    if (!response.ok && response.status !== 404) {
      throw new Error(`Object storage DELETE failed with status ${response.status}`);
    }
  }

  publicUrl(key: string): string {
    if (!this.config.publicBaseUrl) {
      throw new Error('This bucket has no public URL');
    }
    return joinUrl(this.config.publicBaseUrl, key);
  }

  async presignGet({ key, expiresInSeconds }: PresignGetInput) {
    const url = new URL(joinUrl(this.bucketUrl, key));
    url.searchParams.set('X-Amz-Expires', String(expiresInSeconds));
    const signed = await this.client.sign(url.toString(), {
      method: 'GET',
      aws: { signQuery: true },
    });
    return signed.url;
  }

  async readStart(key: string, length: number): Promise<Uint8Array | null> {
    const response = await this.request('GET', key, { range: `bytes=0-${length - 1}` });
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      throw new Error(`Object storage GET failed with status ${response.status}`);
    }
    return new Uint8Array(await response.arrayBuffer()).subarray(0, length);
  }

  async copy(fromKey: string, toKey: string, contentType: string): Promise<void> {
    const response = await this.request('PUT', toKey, {
      'x-amz-copy-source': `/${this.config.bucket}/${fromKey}`,
      'x-amz-metadata-directive': 'REPLACE',
      'content-type': contentType,
    });
    // S3 can answer 200 and still report a failed copy in the body.
    if (!response.ok || !(await response.text()).includes('<CopyObjectResult')) {
      throw new Error(`Object storage copy failed with status ${response.status}`);
    }
  }

  private request(
    method: 'GET' | 'HEAD' | 'PUT' | 'DELETE',
    key: string,
    headers?: Record<string, string>,
  ): Promise<Response> {
    return this.client.fetch(joinUrl(this.bucketUrl, key), {
      method,
      ...(headers ? { headers } : {}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  }
}

/** For tests: `put` stands in for the browser's upload to the presigned URL. */
export class InMemoryObjectStorage implements ObjectStoragePort, PrivateObjectStoragePort {
  readonly objects = new Map<string, StoredObject>();
  private readonly contents = new Map<string, Uint8Array>();

  put(key: string, object: StoredObject, content: Uint8Array = new Uint8Array()): void {
    this.objects.set(key, object);
    this.contents.set(key, content);
  }

  async presignGet({ key, expiresInSeconds }: PresignGetInput): Promise<string> {
    return `https://private.test/${key}?expires=${Date.now() + expiresInSeconds * 1000}`;
  }

  /** Stands in for opening a signed read link at `now`: `null` once it has expired. */
  openSignedUrl(url: string, now = Date.now()): Uint8Array | null {
    const { pathname, searchParams } = new URL(url);
    if (now >= Number(searchParams.get('expires'))) {
      return null;
    }
    return this.contents.get(pathname.slice(1)) ?? null;
  }

  async readStart(key: string, length: number): Promise<Uint8Array | null> {
    return this.contents.get(key)?.subarray(0, length) ?? null;
  }

  async copy(fromKey: string, toKey: string, contentType: string): Promise<void> {
    const object = this.objects.get(fromKey);
    if (!object) {
      throw new Error('Object storage copy failed: the source is missing');
    }
    this.put(toKey, { ...object, contentType }, this.contents.get(fromKey));
  }

  async presignPut({ key, expiresInSeconds }: PresignPutInput): Promise<string> {
    return `https://uploads.test/${key}?X-Amz-Expires=${expiresInSeconds}`;
  }

  async head(key: string): Promise<StoredObject | null> {
    return this.objects.get(key) ?? null;
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
    this.contents.delete(key);
  }

  publicUrl(key: string): string {
    return `https://images.test/${key}`;
  }
}

/** `null` when R2 is not configured; the env schema rejects a partial set. */
export function createObjectStorage(env: AppEnv): ObjectStoragePort | null {
  const {
    R2_ACCOUNT_ID: accountId,
    R2_ACCESS_KEY_ID: accessKeyId,
    R2_SECRET_ACCESS_KEY: secretAccessKey,
    R2_BUCKET: bucket,
    R2_PUBLIC_BASE_URL: publicBaseUrl,
  } = env;
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket || !publicBaseUrl) {
    return null;
  }
  return new R2ObjectStorage({ accountId, accessKeyId, secretAccessKey, bucket, publicBaseUrl });
}

/** The bucket for private files. `null` unless R2 and `R2_PRIVATE_BUCKET` are configured. */
export function createPrivateObjectStorage(env: AppEnv): PrivateObjectStoragePort | null {
  const {
    R2_ACCOUNT_ID: accountId,
    R2_ACCESS_KEY_ID: accessKeyId,
    R2_SECRET_ACCESS_KEY: secretAccessKey,
    R2_PRIVATE_BUCKET: bucket,
  } = env;
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) {
    return null;
  }
  return new R2ObjectStorage({ accountId, accessKeyId, secretAccessKey, bucket });
}
