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
export interface ObjectStoragePort {
  /** A URL that accepts one `PUT` of exactly this content type and length until it expires. */
  presignPut(input: PresignPutInput): Promise<string>;
  /** `null` when nothing is stored under the key. */
  head(key: string): Promise<StoredObject | null>;
  /** Deleting a missing object succeeds. */
  delete(key: string): Promise<void>;
  publicUrl(key: string): string;
}

export interface R2Config {
  readonly accountId: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly bucket: string;
  readonly publicBaseUrl: string;
}

/** Upper bound for one call to R2 from the API. */
const REQUEST_TIMEOUT_MS = 10_000;

const joinUrl = (base: string, key: string) => `${base.replace(/\/+$/, '')}/${key}`;

/** Cloudflare R2 over its S3 API. Keys must be URL-safe; the API builds every one it uses. */
export class R2ObjectStorage implements ObjectStoragePort {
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
    return joinUrl(this.config.publicBaseUrl, key);
  }

  private request(method: 'HEAD' | 'DELETE', key: string): Promise<Response> {
    return this.client.fetch(joinUrl(this.bucketUrl, key), {
      method,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  }
}

/** For tests: `put` stands in for the browser's upload to the presigned URL. */
export class InMemoryObjectStorage implements ObjectStoragePort {
  readonly objects = new Map<string, StoredObject>();

  put(key: string, object: StoredObject): void {
    this.objects.set(key, object);
  }

  async presignPut({ key, expiresInSeconds }: PresignPutInput): Promise<string> {
    return `https://uploads.test/${key}?X-Amz-Expires=${expiresInSeconds}`;
  }

  async head(key: string): Promise<StoredObject | null> {
    return this.objects.get(key) ?? null;
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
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
