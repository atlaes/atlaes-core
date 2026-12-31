import { expect } from 'vitest';
import { crc32 } from '../utils/zip';

/** Reads a stored ZIP by its directory, as an unzip tool does. */
export function unzip(z: Buffer): Record<string, Buffer> {
  const end = z.length - 22;
  expect(z.readUInt32LE(end)).toBe(0x06054b50);
  const out: Record<string, Buffer> = {};
  let at = z.readUInt32LE(end + 16);
  for (let i = 0; i < z.readUInt16LE(end + 10); i++) {
    expect(z.readUInt32LE(at)).toBe(0x02014b50);
    const size = z.readUInt32LE(at + 24);
    const nameLength = z.readUInt16LE(at + 28);
    const name = z.toString('ascii', at + 46, at + 46 + nameLength);
    const local = z.readUInt32LE(at + 42);
    expect(z.readUInt32LE(local)).toBe(0x04034b50);
    const from = local + 30 + z.readUInt16LE(local + 26);
    out[name] = z.subarray(from, from + size);
    expect(crc32(out[name])).toBe(z.readUInt32LE(at + 16));
    at += 46 + nameLength;
  }
  return out;
}
