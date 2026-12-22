import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

// 8 MB of raster data can occupy about 10.7 MB after base64 encoding.
export const jsonByteLimit = 16 * 1024 * 1024;
export function readJson(path: string): unknown {
  const fd = openSync(path, 'r');
  try {
    const { size } = fstatSync(fd);
    if (size > jsonByteLimit) throw Error('JSON byte limit exceeded: ' + jsonByteLimit);
    // Bound allocation and detect a file growing between stat and read.
    const bytes = Buffer.allocUnsafe(size + 1);
    let used = 0;
    while (used <= size) {
      const count = readSync(fd, bytes, used, bytes.length - used, null);
      if (!count) break;
      used += count;
    }
    if (used !== size) throw Error('JSON size changed during read');
    return JSON.parse(bytes.toString('utf8', 0, used));
  } finally {
    closeSync(fd);
  }
}
