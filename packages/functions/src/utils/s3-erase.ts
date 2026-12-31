/**
 * Deletes a stored file for good. The production bucket keeps old versions:
 * a plain delete only hides the file, so every version and every delete
 * marker of the key is removed. Called by services/privacy/erase-files.ts
 * only.
 */

import {
  DeleteObjectCommand,
  ListObjectVersionsCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { linkedBucketName } from './sst-links';

const client = new S3Client({
  region: process.env.AWS_REGION || 'eu-central-1',
});

/** Throws unless nothing of the file is left. */
export async function eraseStoredFile(key: string): Promise<void> {
  if (!key.trim()) throw new Error('No file key');
  const Bucket = linkedBucketName('AtlaesBucket');
  if (!Bucket) {
    // Local development stores no files; a server without its bucket must
    // not report a file as deleted.
    if (process.env.NODE_ENV === 'production')
      throw new Error('File storage is not linked');
    return;
  }
  let KeyMarker: string | undefined;
  let VersionIdMarker: string | undefined;
  do {
    const page = await client.send(
      new ListObjectVersionsCommand({
        Bucket,
        Prefix: key,
        KeyMarker,
        VersionIdMarker,
      })
    );
    // The prefix also matches longer keys: those are other files.
    for (const v of [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])])
      if (v.Key === key)
        await client.send(
          new DeleteObjectCommand({ Bucket, Key: key, VersionId: v.VersionId })
        );
    KeyMarker = page.IsTruncated ? page.NextKeyMarker : undefined;
    VersionIdMarker = page.IsTruncated ? page.NextVersionIdMarker : undefined;
  } while (KeyMarker);
}
