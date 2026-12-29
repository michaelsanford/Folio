import { expect } from "vitest";
import { crc32 } from "../utils/zip";

/** Reads a stored-only zip from its central directory, checking every field that locates data. */
export function readZip(zip: Uint8Array): Record<string, string> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const text = (from: number, length: number) => new TextDecoder().decode(zip.subarray(from, from + length));
  const end = zip.length - 22;
  expect(u32(end)).toBe(0x06054b50);
  let at = u32(end + 16);
  expect(at + u32(end + 12)).toBe(end);
  const files: Record<string, string> = {};
  for (let i = 0; i < u16(end + 10); i++) {
    expect(u32(at)).toBe(0x02014b50);
    expect([u16(at + 8), u16(at + 10)]).toEqual([0x0800, 0]);
    const [crc, size, length, local] = [u32(at + 16), u32(at + 24), u16(at + 28), u32(at + 42)];
    const name = text(at + 46, length);
    expect(u32(local)).toBe(0x04034b50);
    expect([u32(local + 14), u32(local + 18), u32(local + 22)]).toEqual([crc, size, size]);
    expect(text(local + 30, u16(local + 26))).toBe(name);
    const from = local + 30 + u16(local + 26) + u16(local + 28);
    expect(crc32(zip.subarray(from, from + size))).toBe(crc);
    files[name] = text(from, size);
    at += 46 + length;
  }
  expect(at).toBe(end);
  return files;
}
