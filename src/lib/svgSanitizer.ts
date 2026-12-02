import { createElement, type ReactNode } from 'react';

const ALLOWED_SVG_TAGS = new Set([
  'svg',
  'g',
  'defs',
  'lineargradient',
  'radialgradient',
  'stop',
  'marker',
  'clippath',
  'mask',
  'pattern',
  'filter',
  'fedropshadow',
  'fegaussianblur',
  'feoffset',
  'femerge',
  'femergenode',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'path',
  'text',
  'tspan',
  'title',
  'desc',
]);

const REACT_TAG_NAME_MAP: Record<string, string> = {
  lineargradient: 'linearGradient',
  radialgradient: 'radialGradient',
  clippath: 'clipPath',
  fedropshadow: 'feDropShadow',
  fegaussianblur: 'feGaussianBlur',
  feoffset: 'feOffset',
  femerge: 'feMerge',
  femergenode: 'feMergeNode',
};

const ALLOWED_ATTRS = new Set([
  'id',
  'viewbox',
  'xmlns',
  'width',
  'height',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'dx',
  'dy',
  'fx',
  'fy',
  'd',
  'points',
  'fill',
  'fill-opacity',
  'fill-rule',
  'clip-rule',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-opacity',
  'opacity',
  'transform',
  'text-anchor',
  'dominant-baseline',
  'alignment-baseline',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'letter-spacing',
  'word-spacing',
  'offset',
  'stop-color',
  'stop-opacity',
  'gradientunits',
  'gradienttransform',
  'spreadmethod',
  'marker-start',
  'marker-mid',
  'marker-end',
  'markerwidth',
  'markerheight',
  'markerunits',
  'refx',
  'refy',
  'orient',
  'clip-path',
  'mask',
  'filter',
  'stddeviation',
  'result',
  'in',
  'in2',
  'flood-color',
  'flood-opacity',
  'preserveaspectratio',
  'patternunits',
  'patterntransform',
  'href',
  'role',
  'aria-label',
]);

const ATTR_NAME_TO_REACT: Record<string, string> = {
  viewbox: 'viewBox',
  'fill-opacity': 'fillOpacity',
  'fill-rule': 'fillRule',
  'clip-rule': 'clipRule',
  'stroke-width': 'strokeWidth',
  'stroke-linecap': 'strokeLinecap',
  'stroke-linejoin': 'strokeLinejoin',
  'stroke-dasharray': 'strokeDasharray',
  'stroke-dashoffset': 'strokeDashoffset',
  'stroke-opacity': 'strokeOpacity',
  'text-anchor': 'textAnchor',
  'dominant-baseline': 'dominantBaseline',
  'alignment-baseline': 'alignmentBaseline',
  'font-family': 'fontFamily',
  'font-size': 'fontSize',
  'font-weight': 'fontWeight',
  'font-style': 'fontStyle',
  'letter-spacing': 'letterSpacing',
  'word-spacing': 'wordSpacing',
  'stop-color': 'stopColor',
  'stop-opacity': 'stopOpacity',
  gradientunits: 'gradientUnits',
  gradienttransform: 'gradientTransform',
  spreadmethod: 'spreadMethod',
  'marker-start': 'markerStart',
  'marker-mid': 'markerMid',
  'marker-end': 'markerEnd',
  markerwidth: 'markerWidth',
  markerheight: 'markerHeight',
  markerunits: 'markerUnits',
  refx: 'refX',
  refy: 'refY',
  'clip-path': 'clipPath',
  stddeviation: 'stdDeviation',
  'flood-color': 'floodColor',
  'flood-opacity': 'floodOpacity',
  preserveaspectratio: 'preserveAspectRatio',
  patternunits: 'patternUnits',
  patterntransform: 'patternTransform',
  'aria-label': 'aria-label',
};

function isSafeSvgAttrValue(attrNameLower: string, value: string): boolean {
  const trimmed = value.trim();
  const lower = trimmed.toLowerCase();
  if (!lower) return true;
  if (attrNameLower === 'href') {
    return trimmed.startsWith('#');
  }
  if (lower.includes('javascript:') || lower.includes('vbscript:') || lower.includes('data:text/html')) {
    return false;
  }
  if (/url\(\s*['"]?\s*(?:https?:|data:|\/\/)/i.test(lower)) {
    return false;
  }
  return true;
}

export function extractSvgMarkup(raw: string): string {
  const match = raw.match(/<svg[\s\S]*?<\/svg>/i);
  if (!match) return '';
  return match[0]
    .trim()
    .replace(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-f]+;)/gi, '&amp;');
}

function parseSvgDocument(rawSvg: string): { root: Element; viewBox: string } | null {
  const markup = extractSvgMarkup(rawSvg);
  if (!markup || typeof DOMParser === 'undefined') return null;

  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(markup, 'image/svg+xml');
    let root: Element | null = null;
    if (!doc.querySelector('parsererror') && doc.documentElement?.tagName.toLowerCase() === 'svg') {
      root = doc.documentElement;
    } else {
      const htmlDoc = parser.parseFromString(markup, 'text/html');
      const fallbackSvg = htmlDoc.querySelector('svg');
      if (fallbackSvg) {
        root = fallbackSvg;
      }
    }
    if (!root) {
      return null;
    }
    const rawViewBox = root.getAttribute('viewBox') || root.getAttribute('viewbox') || '';
    const viewBoxValid = /^\s*-?\d+(?:\.\d+)?[\s,]+-?\d+(?:\.\d+)?[\s,]+\d+(?:\.\d+)?[\s,]+\d+(?:\.\d+)?\s*$/.test(
      rawViewBox
    );
    const viewBox = viewBoxValid ? rawViewBox.trim() : '0 0 800 500';
    return { root, viewBox };
  } catch {
    return null;
  }
}

function domNodeToReact(node: Node, key: string): ReactNode {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return null;
  }

  const el = node as Element;
  const tagLower = el.tagName.toLowerCase();
  if (!ALLOWED_SVG_TAGS.has(tagLower) || tagLower === 'svg') {
    return null;
  }

  const props: Record<string, unknown> = { key };
  for (let i = 0; i < el.attributes.length; i += 1) {
    const attr = el.attributes[i];
    const nameLower = attr.name.toLowerCase();
    if (!ALLOWED_ATTRS.has(nameLower)) continue;
    if (!isSafeSvgAttrValue(nameLower, attr.value)) continue;
    const reactName = ATTR_NAME_TO_REACT[nameLower] || attr.name;
    props[reactName] = attr.value;
  }

  const children: ReactNode[] = [];
  for (let i = 0; i < el.childNodes.length; i += 1) {
    const rendered = domNodeToReact(el.childNodes[i], `${key}-${i}`);
    if (rendered !== null && rendered !== '') {
      children.push(rendered);
    }
  }

  const reactTag = REACT_TAG_NAME_MAP[tagLower] || tagLower;
  return createElement(reactTag, props, ...children);
}

export function renderSafeSvgToReact(
  rawSvg: string,
  options?: { className?: string; ariaLabel?: string }
): ReactNode | null {
  const parsed = parseSvgDocument(rawSvg);
  if (!parsed) return null;

  const children: ReactNode[] = [];
  for (let i = 0; i < parsed.root.childNodes.length; i += 1) {
    const rendered = domNodeToReact(parsed.root.childNodes[i], `svg-${i}`);
    if (rendered !== null && rendered !== '') {
      children.push(rendered);
    }
  }

  return createElement(
    'svg',
    {
      xmlns: 'http://www.w3.org/2000/svg',
      viewBox: parsed.viewBox,
      preserveAspectRatio: 'xMidYMid meet',
      role: 'img',
      'aria-label': options?.ariaLabel || 'Generated study diagram',
      className: options?.className || 'w-full h-auto max-h-[440px] block',
    },
    ...children
  );
}

function serializeSanitizedNode(node: Node, doc: XMLDocument): Node | null {
  if (node.nodeType === Node.TEXT_NODE) {
    return doc.createTextNode(node.textContent || '');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return null;
  }
  const el = node as Element;
  const tagLower = el.tagName.toLowerCase();
  if (!ALLOWED_SVG_TAGS.has(tagLower) || tagLower === 'svg') {
    return null;
  }
  const cleanTag = REACT_TAG_NAME_MAP[tagLower] || tagLower;
  const clone = doc.createElementNS('http://www.w3.org/2000/svg', cleanTag);
  for (let i = 0; i < el.attributes.length; i += 1) {
    const attr = el.attributes[i];
    const nameLower = attr.name.toLowerCase();
    if (!ALLOWED_ATTRS.has(nameLower)) continue;
    if (!isSafeSvgAttrValue(nameLower, attr.value)) continue;
    clone.setAttribute(attr.name, attr.value);
  }
  for (let i = 0; i < el.childNodes.length; i += 1) {
    const childClone = serializeSanitizedNode(el.childNodes[i], doc);
    if (childClone) clone.appendChild(childClone);
  }
  return clone;
}

export function buildExportableSvgString(
  rawSvg: string,
  targetWidth = 1600,
  targetHeight = 1000
): { svgString: string; width: number; height: number } | null {
  const parsed = parseSvgDocument(rawSvg);
  if (!parsed) return null;

  const parts = parsed.viewBox.split(/[\s,]+/).map(Number);
  const vbW = parts[2] > 0 ? parts[2] : 800;
  const vbH = parts[3] > 0 ? parts[3] : 500;
  const outWidth = targetWidth;
  const outHeight = Math.max(400, Math.round((targetWidth * vbH) / vbW) || targetHeight);

  const outDoc = document.implementation.createDocument('http://www.w3.org/2000/svg', 'svg', null);
  const svgEl = outDoc.documentElement;
  svgEl.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  svgEl.setAttribute('viewBox', parsed.viewBox);
  svgEl.setAttribute('width', String(outWidth));
  svgEl.setAttribute('height', String(outHeight));

  const bg = outDoc.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bg.setAttribute('width', '100%');
  bg.setAttribute('height', '100%');
  bg.setAttribute('fill', '#ffffff');
  svgEl.appendChild(bg);

  for (let i = 0; i < parsed.root.childNodes.length; i += 1) {
    const childClone = serializeSanitizedNode(parsed.root.childNodes[i], outDoc);
    if (childClone) svgEl.appendChild(childClone);
  }

  const serialized = new XMLSerializer().serializeToString(svgEl);
  return { svgString: serialized, width: outWidth, height: outHeight };
}
