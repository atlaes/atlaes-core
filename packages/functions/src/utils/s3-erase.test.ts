import { afterEach, expect, it, vi } from 'vitest';
import {
  DeleteObjectCommand,
  ListObjectVersionsCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { eraseStoredFile } from './s3-erase';

const link = () =>
  vi.stubEnv('SST_RESOURCE_AtlaesBucket', JSON.stringify({ name: 'bucket' }));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('removes every version and marker of this file, on all pages', async () => {
  link();
  const gone: string[] = [];
  vi.spyOn(S3Client.prototype, 'send').mockImplementation((async (
    command: unknown
  ) => {
    if (command instanceof ListObjectVersionsCommand)
      return command.input.KeyMarker
        ? { DeleteMarkers: [{ Key: 'a/1.pdf', VersionId: 'm1' }] }
        : {
            IsTruncated: true,
            NextKeyMarker: 'a/1.pdf',
            NextVersionIdMarker: 'v2',
            Versions: [
              { Key: 'a/1.pdf', VersionId: 'v1' },
              { Key: 'a/1.pdf', VersionId: 'v2' },
              { Key: 'a/1.pdf.other', VersionId: 'x' },
            ],
          };
    if (command instanceof DeleteObjectCommand)
      gone.push(`${command.input.Key}:${command.input.VersionId}`);
    return {};
  }) as never);
  await eraseStoredFile('a/1.pdf');
  expect(gone).toEqual(['a/1.pdf:v1', 'a/1.pdf:v2', 'a/1.pdf:m1']);
});

it('a server without its storage does not report a file as deleted', async () => {
  const send = vi.spyOn(S3Client.prototype, 'send');
  await expect(eraseStoredFile('a/1.pdf')).resolves.toBeUndefined();
  vi.stubEnv('NODE_ENV', 'production');
  await expect(eraseStoredFile('a/1.pdf')).rejects.toThrow('not linked');
  await expect(eraseStoredFile(' ')).rejects.toThrow('No file key');
  expect(send).not.toHaveBeenCalled();
});
