import { renderMath } from './mathPreview';
import { escapeLatex, parseInline, type InlineNode, type VisualGraphic } from '@easy-latex/latex';
import { visualGraphicWidth, type VisualMediaContext } from './visualMedia';

const graphics = new WeakMap<HTMLElement, VisualGraphic>();

function markCommand(node: HTMLElement) {
  if (node.matches('strong, b')) return 'textbf';
  if (node.matches('em, i')) return node.dataset.command === 'emph' ? 'emph' : 'textit';
  return node.matches('u') ? 'underline' : null;
}

function originalText(node: HTMLElement): string | undefined {
  if (node.textContent === node.dataset.display && !node.querySelector('strong, b, em, i, u, [data-latex]')) return node.dataset.original;
}

function escapeText(text: string) {return escapeLatex(text.replace(/\u00a0/g, ' '));}

/** Build DOM without interpreting document text as HTML. */
export function renderInline(host: HTMLElement, source: string) {
  const render = (nodes: InlineNode[], parent: HTMLElement, trackSource = true) => {
    for (const node of nodes) {
      const element = document.createElement(node.text === 'Line break' ? 'br' : node.kind === 'bold' ? 'strong' : node.kind === 'italic' ? 'em' : node.kind === 'underline' ? 'u' : 'span');
      if (node.kind === 'text') {
        element.dataset.original = node.source;
        element.dataset.display = node.text ?? '';
        element.textContent = node.text ?? '';
      } else if (node.kind === 'opaque') {
        element.contentEditable = 'false';
        if (trackSource) element.dataset.latex = node.source;
        if (node.text === 'Comment' || node.text === 'Label') {
          element.hidden = true;
          parent.append(element);
          continue;
        }
        element.title = `${node.text ?? 'LaTeX'} · preserved in source`;
        if (node.children) render(node.children, element, false);
        else if (node.text === 'Equation' && renderMath(element, node.source)) element.className = 'visual-inline-math';
        else if (node.text !== 'Line break') {
          element.className = 'visual-inline-token';
          element.textContent = node.text ?? 'LaTeX';
          if (node.graphic) {
            element.setAttribute('data-visual-graphic', '');
            graphics.set(element, node.graphic);
          }
        }
      } else {
        element.dataset.command = node.command ?? '';
        render(node.children ?? [], element, trackSource);
      }
      parent.append(element);
    }
  };
  host.replaceChildren();
  render(parseInline(source), host);
}

export function showInlineGraphics(host: HTMLElement, context: VisualMediaContext, sourcePath: string): () => void {
  let current = true;
  for (const element of host.querySelectorAll<HTMLElement>('[data-visual-graphic]')) {
    const graphic = graphics.get(element);
    if (!graphic) continue;
    void context.image(graphic.path, sourcePath).catch(() => undefined).then(url => {
      if (!current || !host.contains(element)) return;
      if (!url) {
        element.className = 'visual-inline-token';
        element.textContent = 'Image unavailable';
        return;
      }
      if (element.querySelector('img')?.getAttribute('src') === url) return;
      const image = document.createElement('img');
      image.alt = graphic.path.split('/').at(-1)!;
      image.loading = 'lazy';
      image.draggable = false;
      image.style.width = visualGraphicWidth(graphic.width) ?? '';
      image.addEventListener('error', () => {
        if (!element.contains(image)) return;
        element.className = 'visual-inline-token';
        element.textContent = 'Image unavailable';
      }, {once: true});
      image.src = url;
      element.className = 'visual-inline-image';
      element.replaceChildren(image);
    });
  }
  return () => {current = false;};
}

function serializeNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return escapeText(node.textContent ?? '');
  if (!(node instanceof HTMLElement)) return '';
  if (node.dataset.latex !== undefined) return node.dataset.latex;
  const original = originalText(node);
  if (original !== undefined) return original;
  const content = serializeInline(node);
  const command = markCommand(node);
  if (command) return `\\${command}{${content}}`;
  if (node.matches('div, p')) return `\n${content}`;
  return content;
}

export function serializeInline(host: HTMLElement): string {
  return [...host.childNodes].map(serializeNode).join('');
}

/** Map a DOM boundary to the serialized source, including escaped text and TeX groups. */
export function inlineSourceOffset(host: HTMLElement, container: Node, offset: number): number | null {
  if (!host.contains(container)) return null;
  let node = container;
  let local: number | undefined;
  const element = container instanceof HTMLElement ? container : container.parentElement;
  const token = element?.closest<HTMLElement>('[data-latex]');
  if (token && host.contains(token)) {
    node = token;
    local = token.dataset.latex!.length;
  } else {
    const original = element?.closest<HTMLElement>('[data-original]');
    const raw = original ? originalText(original) : undefined;
    if (original && raw !== undefined && host.contains(original)) {
      const prefix = document.createRange();
      prefix.selectNodeContents(original);
      prefix.setEnd(container, offset);
      const length = prefix.toString().length;
      // An escaped character occupies one position in the editor. Source newlines and
      // their indentation also render as a single space.
      if (original.dataset.display?.length === 1) local = length === 0 ? 0 : raw.length;
      else local = (raw.match(/\r?\n[ \t]*|[\s\S]/g) ?? []).slice(0, length).join('').length;
      node = original;
    }
  }
  local ??= node.nodeType === Node.TEXT_NODE
    ? escapeText((node.textContent ?? '').slice(0, offset)).length
    : [...node.childNodes].slice(0, offset).map(serializeNode).join('').length;
  while (node !== host) {
    if (node instanceof HTMLElement) {
      const mark = markCommand(node);
      local += mark ? mark.length + 2 : Number(node.matches('div, p'));
    }
    for (let previous = node.previousSibling; previous; previous = previous.previousSibling) local += serializeNode(previous).length;
    if (!node.parentNode) return null;
    node = node.parentNode;
  }
  return local;
}

export function inlineTokenOffset(host: HTMLElement, token: HTMLElement): number | null {
  const parent = token.parentNode;
  return parent ? inlineSourceOffset(host, parent, [...parent.childNodes].indexOf(token)) : null;
}

export function insertPlainText(text: string) {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return;
  const range = selection.getRangeAt(0);
  range.deleteContents();
  const node = document.createTextNode(text);
  range.insertNode(node);
  range.setStartAfter(node); range.collapse(true);
  selection.removeAllRanges(); selection.addRange(range);
}

export function insertLineBreak() {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return;
  const range = selection.getRangeAt(0);
  range.deleteContents();
  const lineBreak = document.createElement('br');
  lineBreak.dataset.latex = '\\\\' + '\n';
  range.insertNode(lineBreak);
  range.setStartAfter(lineBreak); range.collapse(true);
  selection.removeAllRanges(); selection.addRange(range);
}
