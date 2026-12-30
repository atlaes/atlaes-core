import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { logger } from './logger';
import { linkedBucketName } from './sst-links';
import { currentFileAudience, fileLinkUrl } from './file-link';

// The linked SST bucket (backend: SST_RESOURCE_AtlaesBucket; crons: the
// `Resource` bundle). In dev, fall back to an env var.
const LINKED_BUCKET = linkedBucketName('AtlaesBucket');
const BUCKET_NAME = LINKED_BUCKET ?? (process.env.AWS_S3_BUCKET || '');

const REGION = process.env.AWS_REGION || 'eu-central-1';

const s3Client = new S3Client({ region: REGION });

// In local dev without a linked bucket, skip S3 operations.
const isS3Available = LINKED_BUCKET !== undefined;

if (!isS3Available) {
  logger.info(
    'S3 bucket not available (local dev) — file storage operations will be skipped'
  );
}

/**
 * Upload a file to S3. Skips in dev mode if no bucket is configured.
 */
export async function uploadFile(
  key: string,
  body: Buffer,
  contentType: string
): Promise<void> {
  if (!isS3Available) {
    logger.info(`S3 upload skipped (dev mode): ${key}`);
    return;
  }
  await s3Client.send(
    new PutObjectCommand({
      Bucket: BUCKET_NAME,
      Key: key,
      Body: body,
      ContentType: contentType,
    })
  );
  logger.info(`S3 upload: ${key}`);
}

const STAFF_LINK_SECONDS = 10 * 60;

export interface OpenedFile {
  /** Null when only the headers were asked for. */
  stream: ReadableStream | null;
  size: number | null;
  contentType: string;
}

/**
 * Get a presigned download URL (valid for 1 hour by default; pass a
 * shorter `expiresIn` in seconds for third-party surfaces).
 * Returns null in dev mode if no bucket is configured.
 *
 * While a staff or law firm request is served, the result is a link of our
 * own API instead (utils/file-link.ts): S3 cannot take a presigned URL back,
 * our link is checked again on every use.
 */
export async function getPresignedUrl(
  key: string,
  expiresIn: number = 3600,
  /** Serve as a download under this file name instead of inline. */
  downloadName?: string
): Promise<string | null> {
  if (!isS3Available) {
    logger.info(`S3 presigned URL skipped (dev mode): ${key}`);
    return null;
  }
  const audience = currentFileAudience();
  if (audience)
    return fileLinkUrl(
      audience,
      key,
      // Whoever has the link can open it: staff links are short, too.
      audience.kind === 'staff'
        ? Math.min(expiresIn, STAFF_LINK_SECONDS)
        : expiresIn,
      downloadName
    );
  const url = await getSignedUrl(
    s3Client,
    new GetObjectCommand({
      Bucket: BUCKET_NAME,
      Key: key,
      ...(downloadName
        ? {
            ResponseContentDisposition: `attachment; filename="${downloadName.replace(/[^\w. -]/g, '_')}"`,
          }
        : {}),
    }),
    { expiresIn }
  );
  return url;
}

/**
 * Download a file from S3. Throws in local dev when no bucket is
 * configured (mirrors `uploadFile`'s guard style, but a missing download
 * has no safe no-op — callers need the bytes to proceed).
 */
export async function downloadFile(key: string): Promise<Buffer> {
  if (!isS3Available) {
    throw new Error(
      `S3 download unavailable (dev mode, no bucket configured): ${key}`
    );
  }
  const response = await s3Client.send(
    new GetObjectCommand({
      Bucket: BUCKET_NAME,
      Key: key,
    })
  );
  if (!response.Body) {
    throw new Error(`S3 object has no body: ${key}`);
  }
  const bytes = await response.Body.transformToByteArray();
  logger.info(`S3 download: ${key}`);
  return Buffer.from(bytes);
}

/**
 * The file as a stream with its stored content type, or null when it is
 * gone. Not read into memory: packs are large and the container is small.
 * With `headersOnly` the object itself is not opened.
 */
export async function openFile(
  key: string,
  opts: { headersOnly?: boolean } = {}
): Promise<OpenedFile | null> {
  if (!isS3Available) return null;
  const target = { Bucket: BUCKET_NAME, Key: key };
  try {
    if (opts.headersOnly) {
      const head = await s3Client.send(new HeadObjectCommand(target));
      return {
        stream: null,
        size: head.ContentLength ?? null,
        contentType: head.ContentType ?? 'application/octet-stream',
      };
    }
    const response = await s3Client.send(new GetObjectCommand(target));
    if (!response.Body) return null;
    return {
      stream: response.Body.transformToWebStream(),
      size: response.ContentLength ?? null,
      contentType: response.ContentType ?? 'application/octet-stream',
    };
  } catch (error) {
    // GetObject says NoSuchKey, HeadObject NotFound.
    const { name } = error as { name?: string };
    if (name === 'NoSuchKey' || name === 'NotFound') return null;
    throw error;
  }
}

/**
 * Delete a file from S3. Skips in dev mode if no bucket is configured.
 */
export async function deleteFile(key: string): Promise<void> {
  if (!isS3Available) {
    logger.info(`S3 delete skipped (dev mode): ${key}`);
    return;
  }
  await s3Client.send(
    new DeleteObjectCommand({
      Bucket: BUCKET_NAME,
      Key: key,
    })
  );
  logger.info(`S3 delete: ${key}`);
}
