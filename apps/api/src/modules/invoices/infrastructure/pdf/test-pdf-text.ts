import { inflateSync } from 'node:zlib';

/** Reads the text back out of a PDF written by pdfkit. Test support only. */

export interface PdfTextItem {
  text: string;
  x: number;
  /** From the bottom of the page. */
  y: number;
}

export interface PdfPage {
  width: number;
  height: number;
  items: PdfTextItem[];
  /** Top to bottom; the items of one baseline joined left to right. */
  lines: string[];
}

const refs = (text: string) => [...text.matchAll(/(\d+) 0 R/g)].map((match) => Number(match[1]));

export function readPdf(pdf: Uint8Array): PdfPage[] {
  const source = Buffer.from(pdf).toString('latin1');
  const objects = new Map<number, string>();
  for (const [, id, body = ''] of source.matchAll(/(\d+) 0 obj\n([\s\S]*?)\nendobj/g)) {
    objects.set(Number(id), body);
  }
  const object = (id: number | undefined) => objects.get(id ?? -1) ?? '';
  const stream = (id: number) => {
    const match = /^([\s\S]*?)\nstream\r?\n([\s\S]*?)\r?\nendstream/.exec(object(id));
    if (!match) return '';
    const [, dictionary = '', data = ''] = match;
    const bytes = Buffer.from(data, 'latin1');
    return (dictionary.includes('FlateDecode') ? inflateSync(bytes) : bytes).toString('latin1');
  };

  const unicode = new Map<number, string[]>();
  /** Glyph code to text, from the font's ToUnicode map. */
  const glyphs = (font: number) => {
    let map = unicode.get(font);
    if (!map) {
      const cmap = stream(refs(/\/ToUnicode (\d+ 0 R)/.exec(object(font))?.[1] ?? '')[0] ?? -1);
      const list = /beginbfrange\s*<\w+>\s*<\w+>\s*\[([\s\S]*?)\]\s*endbfrange/.exec(cmap)?.[1];
      map = [...(list ?? '').matchAll(/<([0-9a-fA-F ]*)>/g)].map(([, hex = '']) =>
        String.fromCharCode(...(hex.match(/[0-9a-fA-F]{4}/g) ?? []).map((u) => parseInt(u, 16))),
      );
      unicode.set(font, map);
    }
    return map;
  };

  const tree = [...objects.values()].find((body) => /\/Type \/Pages\b/.test(body)) ?? '';
  return refs(/\/Kids \[([^\]]*)\]/.exec(tree)?.[1] ?? '').map((pageId) => {
    const page = object(pageId);
    const [, , width = 0, height = 0] = (/\/MediaBox \[([^\]]*)\]/.exec(page)?.[1] ?? '')
      .trim()
      .split(/\s+/)
      .map(Number);
    const resourceRef = /\/Resources (\d+ 0 R)/.exec(page)?.[1];
    const resources = resourceRef ? object(refs(resourceRef)[0]) : page;
    const fonts = new Map(
      [...(/\/Font <<([\s\S]*?)>>/.exec(resources)?.[1] ?? '').matchAll(/\/(\w+) (\d+) 0 R/g)].map(
        ([, name = '', id]) => [name, Number(id)],
      ),
    );
    const content = refs(/\/Contents (\[[^\]]*\]|\d+ 0 R)/.exec(page)?.[1] ?? '')
      .map(stream)
      .join('\n');

    const items: PdfTextItem[] = [];
    let x = 0;
    let y = 0;
    let font = -1;
    const operators = /1 0 0 1 (\S+) (\S+) Tm|\/(\w+) \S+ Tf|\[([^\]]*)\] TJ/g;
    for (const [, tx, ty, name, shown] of content.matchAll(operators)) {
      if (tx !== undefined) [x, y] = [Number(tx), Number(ty)];
      else if (name !== undefined) font = fonts.get(name) ?? -1;
      else {
        const map = glyphs(font);
        const text = [...(shown ?? '').matchAll(/<([0-9a-fA-F]*)>/g)]
          .flatMap(([, hex = '']) => hex.match(/.{4}/g) ?? [])
          .map((code) => map[parseInt(code, 16)] ?? '')
          .join('');
        items.push({ text, x, y });
      }
    }
    return { width, height, items, lines: toLines(items) };
  });
}

function toLines(items: PdfTextItem[]): string[] {
  const baselines = new Map<number, PdfTextItem[]>();
  for (const item of items) {
    const key = Math.round(item.y);
    baselines.set(key, [...(baselines.get(key) ?? []), item]);
  }
  return [...baselines.entries()]
    .sort(([a], [b]) => b - a)
    .map(([, line]) =>
      line
        .sort((a, b) => a.x - b.x)
        .map((item) => item.text.trim())
        .join(' ')
        .trim(),
    );
}
