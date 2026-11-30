const pixelsPerInch = 96;
const texPoint = pixelsPerInch / 72.27;
const millimeter = pixelsPerInch / 25.4;

const paperSizes: Record<string, [number, number]> = {
  a4paper: [210 * millimeter, 297 * millimeter],
  a5paper: [148 * millimeter, 210 * millimeter],
  letterpaper: [8.5 * pixelsPerInch, 11 * pixelsPerInch],
  legalpaper: [8.5 * pixelsPerInch, 14 * pixelsPerInch]
};

export interface ArticleLayout {
  width: number;
  height: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  font: number;
  baseline: number;
  indent: number;
  paragraphGap: number;
  geometryFromLog: boolean;
}

export function stripLatexComments(source: string): string {
  return source.replace(/((?:^|[^\\\r\n])(?:\\\\)*)%[^\r\n]*/gm, '$1');
}

export function latexPreamble(source: string): string {
  const uncommented = stripLatexComments(source);
  const start = uncommented.search(/\\begin\s*\{document\}/);
  return start < 0 ? uncommented : uncommented.slice(0, start);
}

function readLength(value: string | undefined, font = 0): number | undefined {
  const match = /^\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*(mm|cm|in|pt|bp|em)\s*$/.exec(value ?? '');
  if (!match) return undefined;
  const scale = {mm: millimeter, cm: 10 * millimeter, in: pixelsPerInch, pt: texPoint, bp: pixelsPerInch / 72, em: font};
  const length = Number(match[1]) * scale[match[2] as keyof typeof scale];
  return Number.isFinite(length) ? length : undefined;
}

function setLength(preamble: string, command: string, font: number): number | undefined {
  const declarations = [...preamble.matchAll(new RegExp(String.raw`\\setlength\s*\{\\${command}\}\s*\{([^}]+)\}`, 'g'))];
  return readLength(declarations.at(-1)?.[1], font);
}

function logGeometry(log: string): Pick<ArticleLayout, 'width' | 'height' | 'left' | 'right' | 'top' | 'bottom'> | null {
  const report = log.slice(log.lastIndexOf('*geometry* verbose mode'));
  const horizontal = /\* h-part:\(L,W,R\)=\(([^)]+)\)/.exec(report)?.[1]?.split(',').map(value => readLength(value));
  const vertical = /\* v-part:\(T,H,B\)=\(([^)]+)\)/.exec(report)?.[1]?.split(',').map(value => readLength(value));
  const [left, textWidth, right] = horizontal ?? [];
  const [top, textHeight, bottom] = vertical ?? [];
  if (left === undefined || textWidth === undefined || right === undefined || top === undefined || textHeight === undefined || bottom === undefined) return null;
  // Geometry can use a smaller layout on larger stock or shift it on the page.
  const width = readLength(/^\* \\paperwidth=([^\r\n]+)/m.exec(report)?.[1]);
  const height = readLength(/^\* \\paperheight=([^\r\n]+)/m.exec(report)?.[1]);
  const [shiftX, shiftY] = /\* layoutoffset:\(h,v\)=\(([^)]+)\)/.exec(report)?.[1]?.split(',').map(value => readLength(value)) ?? [];
  const x = left + (shiftX ?? 0), y = top + (shiftY ?? 0);
  const paperWidth = width ?? left + textWidth + right;
  const paperHeight = height ?? top + textHeight + bottom;
  return {width: paperWidth, height: paperHeight, left: x, top: y, right: paperWidth - x - textWidth, bottom: paperHeight - y - textHeight};
}

/** Typography and margins for ordinary single-column articles. */
export function readArticleLayout(source: string, compiledLog = ''): ArticleLayout | null {
  const preamble = latexPreamble(source);
  const documentClass = /\\documentclass\s*(?:\[([^\]]*)\]\s*)?\{article\}/.exec(preamble);
  if (!documentClass || /\\(?:twocolumn|onecolumn|newgeometry)\b/.test(stripLatexComments(source))) return null;
  const options = (documentClass[1] ?? '').split(',').map(option => option.trim());
  if (options.includes('twocolumn') || options.includes('twoside')) return null;
  const fontOption = options.includes('12pt') ? [12, 14.5] : options.includes('11pt') ? [10.95, 13.6] : [10, 12];
  const font = fontOption[0]! * texPoint;
  const spread = Number(/^\s*([\d.]+)\s*$/.exec(/\\linespread\s*\{([^}]+)\}/.exec(preamble)?.[1] ?? '')?.[1] ?? 1);
  const geometryOptions = [
    /\\usepackage\s*\[([^\]]*)\]\s*\{geometry\}/.exec(preamble)?.[1] ?? '',
    ...[...preamble.matchAll(/\\geometry\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g)].map(match => match[1] ?? '')
  ].flatMap(value => value.split(/,(?![^{}]*\})/).map(option => option.trim()));
  const paper = [...options, ...geometryOptions.map(option => option.replace(/^paper\s*=\s*/, ''))]
    .reverse().find(option => Object.hasOwn(paperSizes, option)) ?? 'letterpaper';
  let [width, height] = paperSizes[paper]!;
  if ([...options, ...geometryOptions].includes('landscape')) [width, height] = [height, width];

  // The compiled geometry report takes precedence over the estimates used before the first build.
  const compiled = compiledLog ? logGeometry(compiledLog) : null;
  const dimensions = {width, height, left: width * 0.15, right: width * 0.15, top: height * 0.12, bottom: height * 0.13};
  for (const option of geometryOptions) {
    const [key, value] = option.split('=').map(part => part.trim());
    const length = readLength(value, font);
    if (length === undefined) continue;
    if (key === 'margin') dimensions.left = dimensions.right = dimensions.top = dimensions.bottom = length;
    else if (key === 'hmargin') dimensions.left = dimensions.right = length;
    else if (key === 'vmargin') dimensions.top = dimensions.bottom = length;
    else if (key === 'left' || key === 'right' || key === 'top' || key === 'bottom') dimensions[key] = length;
  }
  const page = compiled ?? dimensions;
  if (page.width < 320 || page.height < 400 || page.width > 2000 || page.height > 2600 ||
      Math.min(page.left, page.right, page.top, page.bottom) < 0 ||
      page.width - page.left - page.right < 160 || page.height - page.top - page.bottom < 180) return null;
  return {
    ...page, font, baseline: fontOption[1]! * texPoint * (spread > 0 && spread <= 3 ? spread : 1),
    indent: Math.max(0, Math.min(120, setLength(preamble, 'parindent', font) ?? 15 * texPoint)),
    paragraphGap: Math.max(0, Math.min(100, setLength(preamble, 'parskip', font) ?? 0)),
    geometryFromLog: Boolean(compiled)
  };
}

