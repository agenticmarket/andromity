// Well-formed PNG files for tests of the share-image save path, which accepts only complete PNGs.
import { deflateSync } from "node:zlib";

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Buffer): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function pngChunk(type: string, data: Buffer = Buffer.alloc(0)): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** An RGBA PNG with the given declared size. Its pixel data is a small blank block, which is all the save check reads. */
export function pngBuffer(width = 1080, height = 1080, extra: Buffer[] = []): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const pixels = deflateSync(Buffer.alloc(Math.min(height, 16) * (1 + Math.min(width, 16) * 4)));
  return Buffer.concat([SIGNATURE, pngChunk("IHDR", header), ...extra, pngChunk("IDAT", pixels), pngChunk("IEND")]);
}

export function pngDataUrl(width = 1080, height = 1080): string {
  return "data:image/png;base64," + pngBuffer(width, height).toString("base64");
}
