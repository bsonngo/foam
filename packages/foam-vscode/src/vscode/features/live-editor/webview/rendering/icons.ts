const SVG_NS = 'http://www.w3.org/2000/svg';

export const CODE_ICON_PATH = 'M5 5 2 8l3 3m6-6 3 3-3 3M9 3 7 13';
export const EXTERNAL_LINK_ICON_PATH = 'M6 3H3v10h10v-3M9 3h4v4M13 3 7 9';
export const ZOOM_ICON_PATH = 'M11 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0m-1 3 4 4';

export function createSvgIcon(
  doc: Document,
  paths: string | readonly string[],
  viewBox = '0 0 16 16',
  size = 14
): SVGSVGElement {
  const create = (tag: string): Element =>
    typeof doc.createElementNS === 'function'
      ? doc.createElementNS(SVG_NS, tag)
      : doc.createElement(tag);
  const svg = create('svg') as SVGSVGElement;
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  for (const d of typeof paths === 'string' ? [paths] : paths) {
    const path = create('path');
    path.setAttribute('d', d);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.5');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.append(path);
  }
  return svg;
}
