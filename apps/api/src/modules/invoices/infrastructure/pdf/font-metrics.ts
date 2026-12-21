import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Glyph coverage and advance widths of the bundled fonts, read from their TrueType `cmap` and
 * `hmtx` tables. Coverage decides what prints as `?`; widths size the columns.
 */

const FONT_DIR = path.join(import.meta.dirname, 'fonts');
export const REGULAR_FONT = path.join(FONT_DIR, 'Roboto-Regular.ttf');
export const BOLD_FONT = path.join(FONT_DIR, 'Roboto-Medium.ttf');

export interface FontMetrics {
  has(codePoint: number): boolean;
  /** Width of one line of text in em, so multiply by the font size for points. */
  width(text: string): number;
}

/** Code point to glyph id, from a format 4 or format 12 subtable. */
function readSubtable(font: Buffer, at: number, glyphs: Map<number, number>): void {
  const format = font.readUInt16BE(at);
  if (format === 12) {
    const groups = font.readUInt32BE(at + 12);
    for (let i = 0; i < groups; i++) {
      const group = at + 16 + i * 12;
      const start = font.readUInt32BE(group);
      const end = font.readUInt32BE(group + 4);
      const glyph = font.readUInt32BE(group + 8);
      for (let code = start; code <= end; code++) glyphs.set(code, glyph + code - start);
    }
    return;
  }
  if (format !== 4) return;
  const segments = font.readUInt16BE(at + 6) / 2;
  const ends = at + 14;
  const starts = ends + segments * 2 + 2;
  const deltas = starts + segments * 2;
  const offsets = deltas + segments * 2;
  for (let i = 0; i < segments; i++) {
    const start = font.readUInt16BE(starts + i * 2);
    const end = font.readUInt16BE(ends + i * 2);
    const delta = font.readInt16BE(deltas + i * 2);
    const offset = font.readUInt16BE(offsets + i * 2);
    for (let code = start; code <= end && code !== 0xffff; code++) {
      let glyph = code;
      if (offset) {
        glyph = font.readUInt16BE(offsets + i * 2 + offset + (code - start) * 2);
        if (glyph === 0) continue;
      }
      glyph = (glyph + delta) & 0xffff;
      if (glyph !== 0) glyphs.set(code, glyph);
    }
  }
}

function readFont(file: string): FontMetrics {
  const font = readFileSync(file);
  const tables = new Map<string, number>();
  for (let i = 0; i < font.readUInt16BE(4); i++) {
    const record = 12 + i * 16;
    tables.set(font.toString('ascii', record, record + 4), font.readUInt32BE(record + 8));
  }
  const table = (tag: string) => {
    const offset = tables.get(tag);
    if (offset === undefined) throw new Error(`Font ${path.basename(file)} has no ${tag} table`);
    return offset;
  };

  const cmap = table('cmap');
  const glyphs = new Map<number, number>();
  for (let i = 0; i < font.readUInt16BE(cmap + 2); i++) {
    const record = cmap + 4 + i * 8;
    const platform = font.readUInt16BE(record);
    const encoding = font.readUInt16BE(record + 2);
    // Unicode subtables only.
    if (platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10))) {
      readSubtable(font, cmap + font.readUInt32BE(record + 4), glyphs);
    }
  }

  const unitsPerEm = font.readUInt16BE(table('head') + 18);
  const metricCount = font.readUInt16BE(table('hhea') + 34);
  const hmtx = table('hmtx');
  const advance = (glyph: number) => font.readUInt16BE(hmtx + Math.min(glyph, metricCount - 1) * 4);

  return {
    has: (codePoint) => glyphs.has(codePoint),
    width: (text) => {
      let units = 0;
      for (const char of text) units += advance(glyphs.get(char.codePointAt(0) as number) ?? 0);
      return units / unitsPerEm;
    },
  };
}

let loaded: { regular: FontMetrics; bold: FontMetrics } | undefined;

/** Read on first use, then kept. */
export function fontMetrics(): { regular: FontMetrics; bold: FontMetrics } {
  loaded ??= { regular: readFont(REGULAR_FONT), bold: readFont(BOLD_FONT) };
  return loaded;
}
