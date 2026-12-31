/** Whether a file is what its declared type says: its first bytes decide. */
const STARTS: Record<string, number[]> = {
  'application/pdf': [0x25, 0x50, 0x44, 0x46, 0x2d], // %PDF-
  'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  'image/jpeg': [0xff, 0xd8, 0xff],
  'image/jpg': [0xff, 0xd8, 0xff],
};

export async function contentMatchesType(file: Blob): Promise<boolean> {
  const start = STARTS[file.type];
  if (!start) return false;
  const bytes = new Uint8Array(await file.slice(0, start.length).arrayBuffer());
  return start.every((b, i) => bytes[i] === b);
}
