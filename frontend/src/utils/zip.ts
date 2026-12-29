/**
 * A minimal writer for a plain (not Zip64) .zip with stored entries: what goes
 * into a backup is compressed already. Names are UTF-8.
 */

/** The largest offset and entry count a plain zip holds; the values above them mean Zip64. */
export const ZIP_LIMITS = { bytes: 0xfffffffe, entries: 0xfffe };

export class ZipTooLargeError extends Error {}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** A header: two- and four-byte little-endian fields, then the name. */
function record(fields: [2 | 4, number][], name: Uint8Array = new Uint8Array()): Uint8Array<ArrayBuffer> {
  const length = fields.reduce((sum, [size]) => sum + size, 0);
  const out = new Uint8Array(length + name.length);
  const view = new DataView(out.buffer);
  let at = 0;
  for (const [size, value] of fields) {
    if (size === 2) view.setUint16(at, value, true);
    else view.setUint32(at, value, true);
    at += size;
  }
  out.set(name, length);
  return out;
}

const LOCAL_SIZE = 30;
const CENTRAL_SIZE = 46;
const END_SIZE = 22;
const VERSION = 20;
const UTF8_NAMES = 0x0800;

export class ZipWriter {
  private parts: BlobPart[] = [];
  private directory: Uint8Array<ArrayBuffer>[] = [];
  private offset = 0;
  private directorySize = 0;
  private readonly time: number;
  private readonly date: number;

  constructor(private readonly limits = ZIP_LIMITS, now = new Date()) {
    this.time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    this.date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  }

  /** Refuses, adding nothing, what would not fit in a plain zip. */
  add(path: string, bytes: Uint8Array<ArrayBuffer>): void {
    const name = new TextEncoder().encode(path);
    const local = LOCAL_SIZE + name.length + bytes.length;
    const total = this.offset + local + this.directorySize + CENTRAL_SIZE + name.length + END_SIZE;
    if (this.directory.length >= this.limits.entries || total > this.limits.bytes || name.length > 0xffff) {
      throw new ZipTooLargeError("Too large for a .zip file");
    }
    const crc = crc32(bytes);
    const common: [2 | 4, number][] = [
      [2, VERSION], [2, UTF8_NAMES], [2, 0], [2, this.time], [2, this.date],
      [4, crc], [4, bytes.length], [4, bytes.length], [2, name.length], [2, 0],
    ];
    // As a Blob the browser may keep the content out of memory until it is saved.
    this.parts.push(record([[4, 0x04034b50], ...common], name), new Blob([bytes]));
    const entry = record(
      [[4, 0x02014b50], [2, VERSION], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, this.offset]],
      name,
    );
    this.directory.push(entry);
    this.directorySize += entry.length;
    this.offset += local;
  }

  finish(): Blob {
    const count = this.directory.length;
    const end = record([
      [4, 0x06054b50], [2, 0], [2, 0], [2, count], [2, count],
      [4, this.directorySize], [4, this.offset], [2, 0],
    ]);
    return new Blob([...this.parts, ...this.directory, end], { type: "application/zip" });
  }
}
