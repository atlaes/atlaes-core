/**
 * A ZIP of a few finished files (PDFs, scans), stored without compression.
 * Names come from the caller and have to be plain ASCII file names.
 */

const TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface ZipEntry {
  name: string;
  bytes: Buffer;
}

/** "a.pdf", "a-2.pdf": two entries of one name would hide each other. */
export function uniqueNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    const dot = name.lastIndexOf('.');
    const [stem, ext] =
      dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    let out = name;
    for (let n = 2; used.has(out.toLowerCase()); n++)
      out = `${stem}-${n}${ext}`;
    used.add(out.toLowerCase());
    return out;
  });
}

export function zip(entries: ZipEntry[], at: Date = new Date()): Buffer {
  const names = uniqueNames(entries.map((e) => e.name));
  const date =
    ((Math.max(at.getUTCFullYear(), 1980) - 1980) << 9) |
    ((at.getUTCMonth() + 1) << 5) |
    at.getUTCDate();
  const body: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  entries.forEach(({ bytes }, i) => {
    if (!/^[\w.-]+$/.test(names[i]))
      throw new Error('ZIP entry names must be plain file names');
    const name = Buffer.from(names[i], 'ascii');
    // The part both headers share: version, flags, method, time … lengths.
    const meta = Buffer.alloc(26);
    meta.writeUInt16LE(20, 0);
    meta.writeUInt16LE(date, 8);
    meta.writeUInt32LE(crc32(bytes), 10);
    meta.writeUInt32LE(bytes.length, 14);
    meta.writeUInt32LE(bytes.length, 18);
    meta.writeUInt16LE(name.length, 22);
    body.push(Buffer.from('PK\x03\x04', 'latin1'), meta, name, bytes);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    directory.push(
      Buffer.from('PK\x01\x02\x14\x00', 'latin1'),
      meta,
      tail,
      name
    );
    offset += 4 + meta.length + name.length + bytes.length;
  });
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 0, 'latin1');
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...body, central, end]);
}
