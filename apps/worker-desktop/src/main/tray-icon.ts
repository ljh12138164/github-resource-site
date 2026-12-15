import { deflateSync } from 'node:zlib';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/**
 * 零外部资源生成标准正方形 RGBA PNG（支持 18x18 @1x 与 36x36 @2x Retina，带圆角边框与勾选图标），
 * 用于 macOS 菜单栏 Template 图标（避免 `nativeImage` 无法解码 SVG data URL 导致图标空白）。
 */
export function createTrayIconPngBuffer(size = 18): Buffer {
  const safeSize = Math.max(16, Math.round(size));
  const stride = safeSize * 4 + 1;
  const raw = Buffer.alloc(stride * safeSize);
  const scale = safeSize / 18;

  const setPixel = (x: number, y: number, alpha = 255) => {
    if (x < 0 || y < 0 || x >= safeSize || y >= safeSize) return;
    const offset = y * stride + 1 + x * 4;
    raw[offset] = 0;
    raw[offset + 1] = 0;
    raw[offset + 2] = 0;
    raw[offset + 3] = Math.max(raw[offset + 3]!, alpha);
  };

  // Fill scaled logical pixel blocks on an 18x18 reference grid so both @1x (18px) and @2x (36px) stay crisp
  const paintLogical = (lx: number, ly: number, alpha = 255) => {
    const x0 = Math.floor(lx * scale);
    const x1 = Math.max(x0 + 1, Math.floor((lx + 1) * scale));
    const y0 = Math.floor(ly * scale);
    const y1 = Math.max(y0 + 1, Math.floor((ly + 1) * scale));
    for (let py = y0; py < y1; py++) {
      for (let px = x0; px < x1; px++) {
        setPixel(px, py, alpha);
      }
    }
  };

  for (let y = 2; y <= 15; y++) {
    for (let x = 2; x <= 15; x++) {
      const isCorner =
        (x === 2 && (y === 2 || y === 15)) ||
        (x === 15 && (y === 2 || y === 15));
      if (isCorner) continue;
      const onBorder =
        x === 2 ||
        x === 3 ||
        x === 14 ||
        x === 15 ||
        y === 2 ||
        y === 3 ||
        y === 14 ||
        y === 15;
      if (onBorder) paintLogical(x, y, 240);
    }
  }

  const checkPoints: Array<[number, number]> = [
    [5, 9],
    [6, 10],
    [7, 11],
    [8, 12],
    [9, 11],
    [10, 10],
    [11, 9],
    [12, 8],
    [13, 7],
    [5, 10],
    [6, 11],
    [7, 12],
    [8, 13],
    [9, 12],
    [10, 11],
    [11, 10],
    [12, 9],
    [13, 8],
  ];
  for (const [x, y] of checkPoints) {
    paintLogical(x, y, 255);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(safeSize, 0);
  ihdr.writeUInt32BE(safeSize, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  const idat = deflateSync(raw);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
