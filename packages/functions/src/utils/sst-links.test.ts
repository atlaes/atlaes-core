import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('sst', () => ({
  // What a cron Lambda sees: the link bundle, no SST_RESOURCE_* env vars.
  Resource: {
    AtlaesEmail: { sender: 'atlaes.de' },
    LambdaBucket: { name: 'lambda-bucket' },
  },
}));

import { isLinked, linkedBucketName } from './sst-links';

afterEach(() => {
  delete process.env.SST_RESOURCE_AtlaesBucket;
});

describe('sst-links', () => {
  it('finds a link a Lambda only gets through Resource', () => {
    expect(isLinked('AtlaesEmail')).toBe(true);
    expect(linkedBucketName('LambdaBucket')).toBe('lambda-bucket');
  });

  it('finds a link the Fargate backend gets as SST_RESOURCE_*', () => {
    process.env.SST_RESOURCE_AtlaesBucket = JSON.stringify({
      name: 'svc-bucket',
    });
    expect(isLinked('AtlaesBucket')).toBe(true);
    expect(linkedBucketName('AtlaesBucket')).toBe('svc-bucket');
  });

  it('reports an unlinked resource (local dev)', () => {
    expect(isLinked('AtlaesBucket')).toBe(false);
    expect(linkedBucketName('AtlaesBucket')).toBeUndefined();
  });
});
