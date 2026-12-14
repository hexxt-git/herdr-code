// PNG encoding for pictures painted in the mod.

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(bytes, from, to) {
  let c = 0xffffffff;
  for (let i = from; i < to; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// An uncompressed PNG (stored deflate blocks): no zlib needed, and the dithered pixels wouldn't
// compress much anyway.
export function encodePNG(width, height, rgba) {
  const row = width * 4 + 1;
  const raw = height * row;
  const blocks = Math.ceil(raw / 65535);
  const idatLen = 2 + raw + blocks * 5 + 4;
  const out = new Uint8Array(8 + 25 + 12 + idatLen + 12);
  const dv = new DataView(out.buffer);
  out.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  let o = 8;
  const chunk = (type, len, fill) => {
    dv.setUint32(o, len); o += 4;
    const start = o;
    for (let i = 0; i < 4; i++) out[o++] = type.charCodeAt(i);
    fill();
    dv.setUint32(o, crc32(out, start, o)); o += 4;
  };
  chunk("IHDR", 13, () => {
    dv.setUint32(o, width); dv.setUint32(o + 4, height);
    out.set([8, 6, 0, 0, 0], o + 8); o += 13;
  });
  chunk("IDAT", idatLen, () => {
    out[o++] = 0x78; out[o++] = 0x01;
    let a = 1, b = 0, left = raw, i = 0;
    const byte = (v) => { out[o++] = v; a = (a + v) % 65521; b = (b + a) % 65521; };
    let inBlock = 0;
    const open = () => {
      const len = Math.min(65535, left);
      out[o++] = left <= 65535 ? 1 : 0;
      out[o++] = len & 255; out[o++] = len >> 8; out[o++] = ~len & 255; out[o++] = (~len >> 8) & 255;
      inBlock = len;
    };
    for (let y = 0; y < height; y++) {
      for (let x = -1; x < width * 4; x++) {
        if (!inBlock) open();
        byte(x < 0 ? 0 : rgba[i++]);
        inBlock--; left--;
      }
    }
    dv.setUint32(o, ((b << 16) | a) >>> 0); o += 4;
  });
  chunk("IEND", 0, () => {});
  return out;
}
