import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { readZip } from "../test/readZip";
import { sha256, sha256Hex } from "./sha256";
import { crc32, ZipTooLargeError, ZipWriter } from "./zip";

const bytes = (text: string) => new TextEncoder().encode(text);
const read = async (writer: ZipWriter) => new Uint8Array(await writer.finish().arrayBuffer());

describe("zip", () => {
  it("computes the standard CRC-32", () => {
    expect(crc32(bytes("123456789"))).toBe(0xcbf43926);
    expect(crc32(bytes(""))).toBe(0);
  });

  it("writes entries that read back, with UTF-8 names", async () => {
    const writer = new ZipWriter();
    writer.add("a.txt", bytes("first"));
    writer.add("dossier/reçu é.txt", bytes("second ".repeat(1000)));
    writer.add("empty", bytes(""));
    expect(readZip(await read(writer))).toEqual({
      "a.txt": "first",
      "dossier/reçu é.txt": "second ".repeat(1000),
      empty: "",
    });
  });

  it("refuses rather than pass the limits of a plain zip", async () => {
    const few = new ZipWriter({ bytes: 1000, entries: 1 });
    few.add("a", bytes("x"));
    expect(() => few.add("b", bytes("x"))).toThrow(ZipTooLargeError);
    const small = new ZipWriter({ bytes: 200, entries: 10 });
    expect(() => small.add("a", new Uint8Array(101))).toThrow(ZipTooLargeError);
    small.add("a", new Uint8Array(100)); // 30 + 1 + 100 + 46 + 1 + 22 = 200
    const made = await read(small);
    expect(made.length).toBe(200);
    expect(Object.keys(readZip(made))).toEqual(["a"]);
  });
});

describe("sha256", () => {
  it.each([0, 1, 55, 56, 63, 64, 65, 1000, 100_003])("matches without the browser's own (%i bytes)", async (n) => {
    const data = Uint8Array.from({ length: n }, (_, i) => (i * 31 + 7) % 256);
    const expected = createHash("sha256").update(data).digest("hex");
    expect(Buffer.from(sha256(data)).toString("hex")).toBe(expected);
    expect(await sha256Hex(data)).toBe(expected);
    vi.stubGlobal("crypto", {});
    expect(await sha256Hex(data)).toBe(expected);
    vi.unstubAllGlobals();
  });
});
