import 'server-only';

import { AwsClient } from 'aws4fetch';

import { objectKeySchema } from '@studio/contracts';

import { env } from '@/env';

let client: AwsClient | null = null;

const s3 = () => {
  if (!env.S3_ENDPOINT || !env.S3_BUCKET || !env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY) {
    throw new Error('Object storage is not configured');
  }

  client ??= new AwsClient({
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    service: 's3',
    region: env.S3_REGION,
  });

  return { client, base: `${env.S3_ENDPOINT.replace(/\/$/, '')}/${env.S3_BUCKET}` };
};

/** Path-style URL of an object; keys are validated, so encoding segments is enough. */
const objectUrl = (key: string) => {
  const { base } = s3();
  const valid = objectKeySchema.parse(key);

  return `${base}/${valid.split('/').map(encodeURIComponent).join('/')}`;
};

export const statObject = async (key: string): Promise<number | null> => {
  const response = await s3().client.fetch(objectUrl(key), { method: 'HEAD' });

  if (response.status === 404) {
    return null;
  }

  if (!response.ok) {
    throw new Error(`Object storage HEAD failed with ${response.status}`);
  }

  return Number(response.headers.get('content-length'));
};

/** The first bytes of an object (a ranged GET; never the whole file). */
export const readHead = async (key: string, bytes = 64): Promise<Uint8Array> => {
  const response = await s3().client.fetch(objectUrl(key), {
    headers: { Range: `bytes=0-${bytes - 1}` },
  });

  if (!response.ok) {
    throw new Error(`Object storage GET failed with ${response.status}`);
  }

  return new Uint8Array(await response.arrayBuffer()).subarray(0, bytes);
};

/**
 * Streams an object (optionally one byte range) without buffering it. Returns the storage
 * response so status 206, Content-Range and Content-Length pass through for seeking.
 */
export const fetchObject = async (key: string, range: string | null): Promise<Response> =>
  s3().client.fetch(objectUrl(key), {
    headers: range && /^bytes=\d*-\d*$/.test(range) ? { Range: range } : {},
  });
