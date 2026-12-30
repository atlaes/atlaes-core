import { afterEach, describe, expect, it, vi } from 'vitest';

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
});
