import { afterEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';

// The module reads the linked bucket when it loads.
async function load() {
  vi.resetModules();
  vi.stubEnv('SST_RESOURCE_AtlaesBucket', JSON.stringify({ name: 'test' }));
  vi.stubEnv('AWS_ACCESS_KEY_ID', 'test');
  vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'test');
  const [s3, link] = [await import('./s3'), await import('./file-link')];
  return { s3, link };
}

describe('getPresignedUrl', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('gives staff and the law firm a link of our own, clients an S3 URL', async () => {
    const { s3, link } = await load();
    const client = await s3.getPresignedUrl('claims/a/passport.pdf');
    expect(client).toContain('X-Amz-Signature');

    const staff = await link.withFileAudience(
      { kind: 'staff', userId: 'u1', staffRole: 'manager', claimId: null },
      () => s3.getPresignedUrl('claims/a/passport.pdf', 60)
    );
    expect(staff).not.toContain('X-Amz');
    expect(staff).toContain('/api/files/');
    const token = staff!.split('/api/files/')[1];
    expect(link.readFileLink(token)).toMatchObject({
      key: 'claims/a/passport.pdf',
      audience: { kind: 'staff', userId: 'u1' },
    });
    expect(link.readFileLink(`${token}x`)).toBeNull();
  });

  it('keeps staff links to 10 minutes', async () => {
    const { s3, link } = await load();
    const url = await link.withFileAudience(
      { kind: 'staff', userId: 'u1', staffRole: 'manager', claimId: null },
      () => s3.getPresignedUrl('claims/a/passport.pdf')
    );
    const { iat, exp } = jwt.decode(
      url!.split('/api/files/')[1]
    ) as jwt.JwtPayload;
    expect(exp! - iat!).toBe(600);
  });

  it('opens a file without reading it into memory', async () => {
    const { s3 } = await load();
    const { S3Client } = await import('@aws-sdk/client-s3');
    let read = 0;
    const source = new ReadableStream({
      pull(controller) {
        read += 1;
        controller.enqueue(new Uint8Array([read]));
        if (read === 100) controller.close();
      },
    });
    const send = vi.spyOn(S3Client.prototype, 'send').mockResolvedValue({
      Body: { transformToWebStream: () => source },
      ContentLength: 100,
      ContentType: 'application/pdf',
    } as never);
    const file = await s3.openFile('claims/a/pack.pdf');
    expect(file).toMatchObject({ size: 100, contentType: 'application/pdf' });
    expect(read).toBeLessThan(3);
    const bytes = await new Response(file!.stream).arrayBuffer();
    expect(bytes.byteLength).toBe(100);
    send.mockRestore();
  });

  it('reads only the headers when asked to', async () => {
    const { s3 } = await load();
    const { S3Client, HeadObjectCommand } = await import('@aws-sdk/client-s3');
    const send = vi.spyOn(S3Client.prototype, 'send').mockResolvedValue({
      ContentLength: 100,
      ContentType: 'application/pdf',
    } as never);
    expect(await s3.openFile('a.pdf', { headersOnly: true })).toEqual({
      stream: null,
      size: 100,
      contentType: 'application/pdf',
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toBeInstanceOf(HeadObjectCommand);
    send.mockRejectedValue(
      Object.assign(new Error(), { name: 'NotFound' }) as never
    );
    expect(await s3.openFile('b.pdf', { headersOnly: true })).toBeNull();
    send.mockRestore();
  });
});
