import zlib from 'node:zlib';

const GLYPHS: Record<string, number[]> = {
  '0': [0x3c, 0x46, 0x4a, 0x52, 0x62, 0x42, 0x3c],
  '1': [0x18, 0x38, 0x18, 0x18, 0x18, 0x18, 0x7e],
  '2': [0x3c, 0x42, 0x02, 0x1c, 0x20, 0x40, 0x7e],
  '3': [0x3c, 0x42, 0x02, 0x1c, 0x02, 0x42, 0x3c],
  '4': [0x08, 0x18, 0x28, 0x48, 0x7e, 0x08, 0x08],
  '5': [0x7e, 0x40, 0x7c, 0x02, 0x02, 0x42, 0x3c],
  '6': [0x1c, 0x20, 0x40, 0x7c, 0x42, 0x42, 0x3c],
  '7': [0x7e, 0x02, 0x04, 0x08, 0x10, 0x10, 0x10],
  '8': [0x3c, 0x42, 0x42, 0x3c, 0x42, 0x42, 0x3c],
  '9': [0x3c, 0x42, 0x42, 0x3e, 0x02, 0x04, 0x38],
  'F': [0x7c, 0x40, 0x78, 0x40, 0x40, 0x40, 0x40],
  'P': [0x7c, 0x42, 0x42, 0x7c, 0x40, 0x40, 0x40],
  'Q': [0x3c, 0x42, 0x42, 0x42, 0x4a, 0x44, 0x3a],
  'R': [0x7c, 0x42, 0x42, 0x7c, 0x48, 0x44, 0x42],
  'S': [0x3c, 0x40, 0x38, 0x04, 0x02, 0x42, 0x3c],
  'Z': [0x7e, 0x04, 0x08, 0x10, 0x20, 0x40, 0x7e],
  'x': [0x00, 0x00, 0x42, 0x24, 0x18, 0x24, 0x42],
  'y': [0x00, 0x00, 0x42, 0x42, 0x3e, 0x02, 0x3c],
  'm': [0x00, 0x00, 0x6c, 0x92, 0x92, 0x92, 0x92],
  'k': [0x40, 0x40, 0x48, 0x50, 0x60, 0x50, 0x48],
  'g': [0x00, 0x00, 0x3e, 0x42, 0x3e, 0x02, 0x3c],
  'N': [0x42, 0x62, 0x52, 0x4a, 0x46, 0x42, 0x42],
  '=': [0x00, 0x00, 0x7e, 0x00, 0x7e, 0x00, 0x00],
  '+': [0x00, 0x10, 0x10, 0x7c, 0x10, 0x10, 0x00],
  '<': [0x08, 0x10, 0x20, 0x40, 0x20, 0x10, 0x08],
  ' ': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
};

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

export function renderFixtureTextPng(lines: string[]): string {
  const scale = 3;
  const charW = 8 * scale;
  const lineH = 12 * scale;
  const pad = 16;
  const maxCols = Math.max(8, ...lines.map((l) => l.length));
  const width = pad * 2 + maxCols * charW;
  const height = pad * 2 + lines.length * lineH;

  const rgbRaw = Buffer.alloc(height * (1 + width * 3), 255);
  for (let y = 0; y < height; y++) rgbRaw[y * (1 + width * 3)] = 0;

  lines.forEach((line, li) => {
    for (let ci = 0; ci < line.length; ci++) {
      const glyph = GLYPHS[line[ci]] || GLYPHS[' '];
      for (let gy = 0; gy < 7; gy++) {
        const bits = glyph[gy];
        for (let gx = 0; gx < 7; gx++) {
          if (bits & (1 << (6 - gx))) {
            for (let sy = 0; sy < scale; sy++) {
              for (let sx = 0; sx < scale; sx++) {
                const px = pad + ci * charW + gx * scale + sx;
                const py = pad + li * lineH + gy * scale + sy;
                if (px < width && py < height) {
                  const off = py * (1 + width * 3) + 1 + px * 3;
                  rgbRaw[off] = 0;
                  rgbRaw[off + 1] = 0;
                  rgbRaw[off + 2] = 0;
                }
              }
            }
          }
        }
      }
    }
  });

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2; // RGB
  const idat = zlib.deflateSync(rgbRaw);
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

export const DIAGRAM_FIXTURE_LINES: Record<string, string[]> = {
  'PHY-11-09': ['m = 5 kg', '30 deg'],
  'PHY-12-04': ['P=10 Q=20', 'R=15 S=?'],
  'PHY-12-11': ['LCR Z', 'R + X'],
  'PHY-12-23': ['AC -> DC', 'Bridge'],
  'CHE-11-07': ['O2 MO', '1s 2s 2p'],
  'CHE-11-20': ['CH3-CH-CO', 'OH'],
  'CHE-12-10': ['Delta G', 'Fe2O3 + C'],
  'CHE-12-13': ['e_g t_2g', 'Fe CN 6'],
  'MAT-11-09': ['x+2y<=8', '2x+y<=8'],
  'MAT-11-16': ['y2 = 12x', 'Focus'],
  'MAT-12-13': ['x2+y2=a2', 'Area'],
  'MAT-12-20': ['Z=3x+4y', 'x+y<=4'],
  'BIO-11-06': ['Dicot', 'Monocot'],
  'BIO-11-08': ['Lipid', 'Bilayer'],
  'BIO-11-20': ['pO2 Curve', 'Bohr'],
  'BIO-11-21': ['ECG P QRS', 'T wave'],
  'BIO-12-03': ['LH Surge', 'Cycle'],
  'BIO-12-09': ['DNA Fork', '5->3'],
  'BIO-12-16': ['pBR322', 'ori ampR'],
  'BIO-12-20': ['J vs S', 'Curve K'],
};

export function getDiagramFixtureForQuestion(questionId: string): string | null {
  const lines = DIAGRAM_FIXTURE_LINES[questionId];
  if (!lines) return null;
  return renderFixtureTextPng(lines);
}
