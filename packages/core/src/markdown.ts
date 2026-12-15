import * as Y from 'yjs';
import { blockRange } from './blocks.js';
import type { Range } from './time.js';

/**
 * The editor's body subset (StarterKit without links/underline, plus mentions and dated blocks) as Markdown.
 * `ref` writes a mention target, `lookup` reads one back; `bound`/`parseBound` write and read `:::when` dates.
 */
export interface MarkdownContext {
  ref(entityId: string): string;
  lookup(ref: string): string | undefined;
  bound(range: Range): { from?: string; to?: string };
  parseBound(range: { from?: string; to?: string }): Range | undefined;
}

type Marks = Record<string, object>;
const isEl = (c: unknown): c is Y.XmlElement => c instanceof Y.XmlElement;

// ---------- writing ----------

const escapeText = (s: string) => s.replace(/([\\`*_~[\]])/g, '\\$1');

/** Inline code fenced by more backticks than it contains, padded when it starts or ends with one. */
function codeSpan(text: string): string {
  const fence = '`'.repeat(Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length)) + 1);
  const pad = /^`|`$|^ .* $/.test(text) ? ' ' : '';
  return fence + pad + text + pad + fence;
}

function inline(el: Y.XmlElement, ctx: MarkdownContext): string {
  let out = '';
  for (const child of el.toArray()) {
    if (child instanceof Y.XmlText) {
      for (const op of child.toDelta() as { insert?: unknown; attributes?: Marks }[]) {
        if (typeof op.insert !== 'string') continue;
        const marks = op.attributes ?? {};
        let text = marks.code ? codeSpan(op.insert) : escapeText(op.insert).replace(/\n/g, '\\\n');
        if (marks.strike) text = `~~${text}~~`;
        if (marks.italic) text = `*${text}*`;
        if (marks.bold) text = `**${text}**`;
        out += text;
      }
    } else if (isEl(child) && child.nodeName === 'mention') {
      const id = child.getAttribute('entityId');
      if (typeof id === 'string') out += `[[${ctx.ref(id)}]]`;
    } else if (isEl(child) && child.nodeName === 'hardBreak') out += '\\\n';
  }
  // a line that starts like another block must not be read back as one
  return out
    .replace(/^(\d+)([.)])(?=\s|$)/gm, '$1\\$2')
    .replace(/^(#|>|[-+](?=\s|$)|:::|-{3,}$)/gm, '\\$1');
}

const indent = (text: string, by: string, first: string) =>
  text.split('\n').map((l, i) => (i === 0 ? first + l : l ? by + l : l)).join('\n');

function block(el: Y.XmlElement, ctx: MarkdownContext): string {
  const children = el.toArray().filter(isEl);
  switch (el.nodeName) {
    case 'heading':
      return '#'.repeat(Math.min(6, Math.max(1, Number(el.getAttribute('level')) || 1))) + ' ' + inline(el, ctx);
    case 'horizontalRule':
      return '---';
    case 'codeBlock': {
      const text = el.toArray().map((c) => (c instanceof Y.XmlText ? c.toString() : '')).join('');
      const fence = '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
      const lang = el.getAttribute('language');
      return `${fence}${typeof lang === 'string' ? lang : ''}\n${text}\n${fence}`;
    }
    case 'blockquote':
      return blocks(children, ctx).split('\n').map((l) => (l ? '> ' + l : '>')).join('\n');
    case 'bulletList':
    case 'orderedList': {
      const start = Number(el.getAttribute('start')) || 1;
      return children
        .map((item, i) => {
          const marker = el.nodeName === 'bulletList' ? '- ' : `${start + i}. `;
          const kids = item.toArray().filter(isEl);
          // consecutive paragraphs need a blank line between them, or they read back as one
          const body = kids.map((c, k) => (k && c.nodeName === 'paragraph' ? '\n' : '') + block(c, ctx)).join('\n');
          return indent(body, ' '.repeat(marker.length), marker).trimEnd();
        })
        .join('\n');
    }
    default:
      return inline(el, ctx); // paragraph, and anything unknown keeps its text
  }
}

/** One top-level block as written in the file, including its `:::when` wrapper. Empty paragraphs give ''. */
export function blockToMarkdown(el: Y.XmlElement, ctx: MarkdownContext): string {
  const text = block(el, ctx);
  const range = blockRange(el);
  if (!range) return text;
  const b = ctx.bound(range);
  const attrs = (['from', 'to'] as const)
    .filter((k) => b[k] !== undefined)
    .map((k) => ` ${k}="${b[k]!.replace(/["\\]/g, '\\$&')}"`);
  return `:::when${attrs.join('')}\n${text}\n:::`;
}

function blocks(els: Y.XmlElement[], ctx: MarkdownContext): string {
  return els.map((el) => blockToMarkdown(el, ctx)).filter(Boolean).join('\n\n');
}

/** Each top-level node with its Markdown, so imports can line a file up with the doc. */
export function bodyChunks(body: Y.XmlFragment, ctx: MarkdownContext): { node: Y.XmlElement | Y.XmlText | Y.XmlHook; text: string }[] {
  return body.toArray().map((node) => ({
    node,
    text: isEl(node) ? blockToMarkdown(node, ctx) : node instanceof Y.XmlText ? escapeText(node.toString()) : '',
  }));
}

/** The body as Markdown. Bare top-level text (never made by the editor) is written as a paragraph. */
export function bodyToMarkdown(body: Y.XmlFragment, ctx: MarkdownContext): string {
  return bodyChunks(body, ctx).map((c) => c.text).filter(Boolean).join('\n\n');
}

// ---------- reading ----------

type Seg = { text: string; marks: Marks } | { mention: string } | { hardBreak: true };
const TOGGLES: [string, string][] = [['**', 'bold'], ['__', 'bold'], ['~~', 'strike'], ['*', 'italic'], ['_', 'italic']];

function parseInline(src: string, ctx: MarkdownContext): Seg[] {
  const segs: Seg[] = [];
  const open: Record<string, boolean> = {};
  const push = (text: string, extra: Marks = {}) => {
    const marks: Marks = { ...Object.fromEntries(Object.keys(open).filter((k) => open[k]).map((k) => [k, {}])), ...extra };
    const last = segs.at(-1);
    if (last && 'text' in last && JSON.stringify(last.marks) === JSON.stringify(marks)) last.text += text;
    else segs.push({ text, marks });
  };
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === '\\' && src[i + 1] === '\n') {
      segs.push({ hardBreak: true });
      i += 2;
    } else if (c === '\\' && i + 1 < src.length && /[!-/:-@[-`{-~]/.test(src[i + 1]!)) {
      push(src[i + 1]!);
      i += 2;
    } else if (c === '\n') {
      push(' '); // a soft line break
      i++;
    } else if (c === '`') {
      const run = /^`+/.exec(src.slice(i))![0];
      const close = new RegExp(`(?<!\`)${run}(?!\`)`, 'g');
      close.lastIndex = i + run.length;
      const end = close.exec(src)?.index;
      if (end === undefined) {
        push(run);
        i += run.length;
        continue;
      }
      let code = src.slice(i + run.length, end);
      if (/^ .* $/.test(code) && code.trim()) code = code.slice(1, -1);
      push(code, { code: {} });
      i = end + run.length;
    } else if (src.startsWith('[[', i) && src.indexOf(']]', i + 2) > 0) {
      const end = src.indexOf(']]', i + 2);
      const ref = src.slice(i + 2, end);
      const id = ctx.lookup(ref);
      if (id) segs.push({ mention: id });
      else push(`[[${ref}]]`); // unknown names stay as text rather than vanish
      i = end + 2;
    } else {
      const t = TOGGLES.find(([f]) => src.startsWith(f, i));
      // `_` inside a word (snake_case) is not emphasis
      const inWord = !!t && t[0][0] === '_' && /\w/.test(src[i - 1] ?? '') && /\w/.test(src[i + t[0].length] ?? '');
      // a marker only opens when it is closed later on; otherwise it is plain text
      if (t && !inWord && (open[t[1]] || src.indexOf(t[0], i + t[0].length) > i + t[0].length)) {
        open[t[1]] = !open[t[1]];
        i += t[0].length;
      } else {
        push(c);
        i++;
      }
    }
  }
  return segs.filter((s) => !('text' in s) || s.text);
}

function inlineNodes(src: string, ctx: MarkdownContext): (Y.XmlText | Y.XmlElement)[] {
  const out: (Y.XmlText | Y.XmlElement)[] = [];
  let text: Y.XmlText | undefined;
  let at = 0;
  for (const s of parseInline(src, ctx)) {
    if ('text' in s) {
      if (!text) {
        text = new Y.XmlText();
        at = 0;
        out.push(text);
      }
      text.insert(at, s.text, s.marks);
      at += s.text.length;
      continue;
    }
    text = undefined;
    const el = new Y.XmlElement('mention' in s ? 'mention' : 'hardBreak');
    if ('mention' in s) el.setAttribute('entityId', s.mention);
    out.push(el);
  }
  return out;
}

function element(name: string, attrs: Record<string, unknown>, children: (Y.XmlElement | Y.XmlText)[]): Y.XmlElement {
  const el = new Y.XmlElement(name);
  // Yjs XML attributes are typed as strings but store any JSON value (y-prosemirror stores numbers)
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v as string);
  if (children.length) el.insert(0, children);
  return el;
}

const LIST = /^(\s*)([-*+]|\d{1,9}[.)])(?:\s+|$)/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([^`\s]*)/;
const HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const HEADING = /^\s{0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/;
const QUOTE = /^\s{0,3}>/;
const indentOf = (l: string) => l.length - l.trimStart().length;
const startsBlock = (l: string) => HEADING.test(l) || HR.test(l) || QUOTE.test(l) || LIST.test(l) || FENCE.test(l) || l.startsWith(':::');

export interface Chunk {
  /** The source text of this top-level block, trimmed. */
  text: string;
  nodes: Y.XmlElement[];
}

/** Splits Markdown into top-level blocks. Anything it doesn't recognise becomes a paragraph, so no text is lost. */
export function markdownChunks(md: string, ctx: MarkdownContext): Chunk[] {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const out: Chunk[] = [];
  let i = 0;
  const take = (from: number, nodes: Y.XmlElement[]) => out.push({ text: lines.slice(from, i).join('\n').trim(), nodes });
  while (i < lines.length) {
    const line = lines[i]!;
    const from = i;
    if (!line.trim()) {
      i++;
      continue;
    }
    const when = /^:::when\b(.*)$/.exec(line);
    if (when) {
      let depth = 1;
      let j = i + 1;
      for (; j < lines.length; j++) {
        if (/^:::\w/.test(lines[j]!)) depth++;
        else if (/^:::\s*$/.test(lines[j]!) && --depth === 0) break;
      }
      const attrs = Object.fromEntries(
        [...when[1]!.matchAll(/(\w+)="((?:[^"\\]|\\.)*)"/g)].map((m) => [m[1]!, m[2]!.replace(/\\(.)/g, '$1')]),
      );
      const range = ctx.parseBound(attrs);
      const inner = markdownChunks(lines.slice(i + 1, j).join('\n'), ctx).flatMap((c) => c.nodes);
      i = Math.min(j + 1, lines.length);
      // an unreadable date keeps the text, undated, rather than losing it
      if (range) for (const n of inner) n.setAttribute('when', range as unknown as string);
      take(from, inner);
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const close = new RegExp(`^\\s{0,3}${fence[1]![0] === '`' ? '`' : '~'}{${fence[1]!.length},}\\s*$`);
      let j = i + 1;
      while (j < lines.length && !close.test(lines[j]!)) j++;
      const text = lines.slice(i + 1, j).join('\n');
      i = Math.min(j + 1, lines.length);
      take(from, [element('codeBlock', fence[2] ? { language: fence[2] } : {}, text ? [new Y.XmlText(text)] : [])]);
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      i++;
      take(from, [element('heading', { level: heading[1]!.length }, inlineNodes(heading[2] ?? '', ctx))]);
      continue;
    }
    if (HR.test(line)) {
      i++;
      take(from, [element('horizontalRule', {}, [])]);
      continue;
    }
    if (QUOTE.test(line)) {
      while (i < lines.length && QUOTE.test(lines[i]!)) i++;
      const inner = lines.slice(from, i).map((l) => l.replace(/^\s{0,3}> ?/, '')).join('\n');
      take(from, [element('blockquote', {}, markdownToBody(inner, ctx))]);
      continue;
    }
    const list = LIST.exec(line);
    if (list) {
      const ordered = /\d/.test(list[2]!);
      const base = list[1]!.length;
      const items: string[][] = [];
      let width = 0;
      while (i < lines.length) {
        const l = lines[i]!;
        const m = LIST.exec(l);
        if (m && m[1]!.length === base && /\d/.test(m[2]!) === ordered) {
          width = base + m[2]!.length + 1;
          items.push([l.slice(m[0].length)]);
        } else if (l.trim() && indentOf(l) > base) items.at(-1)!.push(l.slice(Math.min(indentOf(l), width)));
        // a blank line stays in the list only when the list goes on after it
        else if (!l.trim() && lines[i + 1]?.trim() && (indentOf(lines[i + 1]!) > base || LIST.exec(lines[i + 1]!)?.[1]!.length === base)) items.at(-1)!.push('');
        else break;
        i++;
      }
      const lis = items.map((it) => {
        const kids = markdownToBody(it.join('\n'), ctx);
        return element('listItem', {}, kids.length ? kids : [element('paragraph', {}, [])]);
      });
      take(from, [element(ordered ? 'orderedList' : 'bulletList', ordered ? { start: Number.parseInt(list[2]!, 10) } : {}, lis)]);
      continue;
    }
    i++;
    while (i < lines.length && lines[i]!.trim() && !startsBlock(lines[i]!)) i++;
    take(from, [element('paragraph', {}, inlineNodes(lines.slice(from, i).map((l) => l.trim()).join('\n'), ctx))]);
  }
  return out;
}

/** Top-level body nodes read from Markdown, ready to insert into an entity body. */
export function markdownToBody(md: string, ctx: MarkdownContext): Y.XmlElement[] {
  return markdownChunks(md, ctx).flatMap((c) => c.nodes);
}
