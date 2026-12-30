import { execFileSync } from 'child_process';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { unzip } from '../test/unzip';
import { crc32, uniqueNames, zip } from './zip';

describe('zip', () => {
  it('has the standard check sum', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
  });
  it('gives every file back', () => {
    const files = [
      { name: 'a.pdf', bytes: Buffer.from('%PDF one') },
      { name: 'b.pdf', bytes: Buffer.from([0, 255, 10, 13]) },
      { name: 'empty.pdf', bytes: Buffer.alloc(0) },
    ];
    const z = zip(files, new Date('2027-01-20T10:00:00Z'));
    expect(unzip(z)).toEqual(
      Object.fromEntries(files.map((f) => [f.name, f.bytes]))
    );
    // A second opinion where Python is installed.
    const path = join(mkdtempSync(join(tmpdir(), 'zip-')), 'x.zip');
    writeFileSync(path, z);
    let listed: string | null = null;
    try {
      listed = execFileSync('python3', ['-I', '-m', 'zipfile', '-t', path], {
        encoding: 'utf8',
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (listed !== null) expect(listed).not.toMatch(/corrupt/i);
  });
  it('hides no file behind another of its name and takes no paths', () => {
    expect(uniqueNames(['a.pdf', 'a.pdf', 'A.pdf'])).toEqual([
      'a.pdf',
      'a-2.pdf',
      'A-3.pdf',
    ]);
    expect(() => zip([{ name: '../a.pdf', bytes: Buffer.alloc(1) }])).toThrow();
  });
});
