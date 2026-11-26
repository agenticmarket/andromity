const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_SIDE = 2160;
const MAX_EXTRA_BYTES = 64 * 1024;
const CRITICAL = new Set(["IHDR", "PLTE", "IDAT", "IEND"]);
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Buffer, start: number, end: number): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function invalid(): never {
  throw new Error("Invalid usage image");
}

/** Decode only a bounded, well-formed PNG like the share canvas exports (the Usage tab and the home card): every chunk
 *  whole with a correct checksum, the header first and the end marker last with nothing after it, only image chunks
 *  plus at most 64 KB of optional ones, and no more compressed pixel data than the declared size could need. */
export function decodeUsagePng(value: unknown): Buffer {
  if (typeof value !== "string" || value.length > 12_000_000 ||
      !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    invalid();
  }
  const bytes = Buffer.from(value.slice("data:image/png;base64,".length), "base64");
  if (bytes.length < 8 || !bytes.subarray(0, 8).equals(SIGNATURE)) invalid();
  let offset = 8;
  let pixelBytes = 0;
  let extraBytes = 0;
  let rawLimit = 0;
  let ended = false;
  while (offset < bytes.length) {
    if (ended || offset + 12 > bytes.length) invalid();
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("latin1", offset + 4, offset + 8);
    const end = offset + 8 + length;
    if (!/^[A-Za-z]{4}$/.test(type) || end + 4 > bytes.length) invalid();
    if (crc32(bytes, offset + 4, end) !== bytes.readUInt32BE(end)) invalid();
    const first = offset === 8;
    if (first !== (type === "IHDR")) invalid();
    if (type === "IHDR") {
      if (length !== 13) invalid();
      const width = bytes.readUInt32BE(offset + 8);
      const height = bytes.readUInt32BE(offset + 12);
      const depth = bytes[offset + 16];
      const channels = CHANNELS[bytes[offset + 17]];
      if (!width || !height || width > MAX_SIDE || height > MAX_SIDE || !channels || ![1, 2, 4, 8, 16].includes(depth)) invalid();
      const raw = height * (1 + Math.ceil((width * channels * depth) / 8));
      rawLimit = Math.ceil(raw * 1.1) + 1024;
    } else if (type === "IDAT") {
      pixelBytes += length;
      if (pixelBytes > rawLimit) invalid();
    } else if (type === "IEND") {
      if (length !== 0) invalid();
      ended = true;
    } else if (CRITICAL.has(type) || type[0] === type[0].toUpperCase()) {
      if (type !== "PLTE") invalid();
    } else {
      extraBytes += length;
      if (extraBytes > MAX_EXTRA_BYTES) invalid();
    }
    offset = end + 4;
  }
  if (!ended || pixelBytes === 0) invalid();
  return bytes;
}

const FORMATS: readonly string[] = ["square", "landscape", "story"];
const KINDS: readonly string[] = ["activity", "daily", "week"];

/** The file name a saved share image starts with; anything but a known format or card falls back to the defaults. */
export function shareImageName(kind: unknown, format: unknown, now: Date = new Date()): string {
  const card = typeof kind === "string" && KINDS.includes(kind) ? kind : "recap";
  const shape = typeof format === "string" && FORMATS.includes(format) ? format : "square";
  return `andromity-${card}-${shape}-${now.toISOString().slice(0, 10)}.png`;
}
