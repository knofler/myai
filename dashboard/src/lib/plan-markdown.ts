// A small markdown reader for the Plans pages (lib/markdown.tsx is the
// showcase/README renderer; plans need task lists, nesting, heading ids and
// mermaid fences, and a tree rather than elements) — the subset the fleet's plan
// files use (GitHub-flavoured: headings, paragraphs, nested and task lists,
// block quotes, fenced code incl. ```mermaid, tables, rules; inline code,
// bold, italic, strike, links). It returns a plain tree that
// components/plans/markdown.tsx renders as React elements — never raw HTML, so
// a plan file can't inject markup into the app. Raw HTML in a plan is shown as
// text. No dependency: the dashboard stays at five runtime packages.

export type Inline =
  | { t: 'text'; v: string }
  | { t: 'code'; v: string }
  | { t: 'strong' | 'em' | 'del'; c: Inline[] }
  | { t: 'link'; href: string; c: Inline[] }
  | { t: 'br' };

export type Block =
  | { t: 'heading'; level: number; c: Inline[]; text: string; id: string }
  | { t: 'para'; c: Inline[] }
  | { t: 'list'; ordered: boolean; start: number; items: Array<{ task: 'done' | 'doing' | 'open' | null; blocks: Block[] }> }
  | { t: 'code'; lang: string; v: string }
  | { t: 'quote'; blocks: Block[] }
  | { t: 'table'; head: Inline[][]; align: Array<'left' | 'center' | 'right' | null>; rows: Inline[][][] }
  | { t: 'hr' };

/** "Phase 2 — The screen!" → "phase-2-the-screen" (stable section ids for the table of contents). */
export function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/<[^>]+>/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'section';
}

// ── inline ───────────────────────────────────────────────────────────────────

const SAFE_HREF = /^(https?:|mailto:|\/(?!\/)|#|\.{0,2}\/)/i;

export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  let text = '';
  const flush = () => {
    if (text) out.push({ t: 'text', v: text });
    text = '';
  };
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    const rest = src.slice(i);
    if (ch === '\\' && i + 1 < src.length && /[\\`*_{}[\]()#+\-.!|~<>]/.test(src[i + 1])) {
      text += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === '`') {
      const run = rest.match(/^`+/)![0];
      const end = src.indexOf(run, i + run.length);
      if (end > -1) {
        flush();
        out.push({ t: 'code', v: src.slice(i + run.length, end).replace(/^ (.*) $/, '$1') });
        i = end + run.length;
        continue;
      }
    }
    if (ch === '[') {
      const m = rest.match(/^\[((?:[^\]\\]|\\.|\[[^\]]*\])*)\]\(\s*<?([^)\s>]*)>?(?:\s+"[^"]*")?\s*\)/);
      if (m) {
        flush();
        const href = m[2];
        if (SAFE_HREF.test(href)) out.push({ t: 'link', href, c: parseInline(m[1]) });
        else out.push(...parseInline(m[1]));
        i += m[0].length;
        continue;
      }
    }
    if (ch === '!' && src[i + 1] === '[') {
      const m = rest.match(/^!\[([^\]]*)\]\([^)]*\)/);
      if (m) {
        text += m[1] ? `[image: ${m[1]}]` : '';
        i += m[0].length;
        continue;
      }
    }
    if (ch === '<') {
      const m = rest.match(/^<(https?:\/\/[^\s>]+)>/);
      if (m) {
        flush();
        out.push({ t: 'link', href: m[1], c: [{ t: 'text', v: m[1] }] });
        i += m[0].length;
        continue;
      }
      if (/^<br\s*\/?>/i.test(rest)) {
        flush();
        out.push({ t: 'br' });
        i += rest.match(/^<br\s*\/?>/i)![0].length;
        continue;
      }
    }
    if (ch === '~' && src[i + 1] === '~') {
      const end = src.indexOf('~~', i + 2);
      if (end > i + 2) {
        flush();
        out.push({ t: 'del', c: parseInline(src.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    if (ch === '*' || ch === '_') {
      const dbl = src[i + 1] === ch;
      const mark = dbl ? ch + ch : ch;
      // `_` only at a word boundary (snake_case stays text).
      const leftOk = ch === '*' || i === 0 || !/[\p{L}\p{N}]/u.test(src[i - 1]);
      const next = src[i + mark.length];
      if (leftOk && next && next !== ' ' && next !== ch) {
        let end = i + mark.length;
        for (;;) {
          end = src.indexOf(mark, end);
          if (end < 0) break;
          const after = src[end + mark.length];
          const before = src[end - 1];
          if (before !== ' ' && (ch === '*' || !after || !/[\p{L}\p{N}]/u.test(after)) && (dbl || src[end + 1] !== ch)) break;
          end += 1;
        }
        if (end > i + mark.length) {
          flush();
          out.push({ t: dbl ? 'strong' : 'em', c: parseInline(src.slice(i + mark.length, end)) });
          i = end + mark.length;
          continue;
        }
      }
    }
    if (ch === 'h' && /^https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"]/.test(rest) && (i === 0 || /[\s(]/.test(src[i - 1]))) {
      const url = rest.match(/^https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"]/)![0];
      flush();
      out.push({ t: 'link', href: url, c: [{ t: 'text', v: url }] });
      i += url.length;
      continue;
    }
    text += ch;
    i++;
  }
  flush();
  return out;
}

/** The plain text of inline content (heading ids, table-of-contents labels). */
export function inlineText(c: Inline[]): string {
  return c.map((n) => (n.t === 'text' || n.t === 'code' ? n.v : n.t === 'br' ? ' ' : inlineText(n.c))).join('');
}

// ── blocks ───────────────────────────────────────────────────────────────────

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+-]*)/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR = /^ {0,3}([-*_])(\s*\1){2,}\s*$/;
const LIST_ITEM = /^( {0,12})([-*+]|\d{1,9}[.)])(\s+|$)(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (s[i] === '`') {
      inCode = !inCode;
      cur += '`';
    } else if (s[i] === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
    } else cur += s[i];
  }
  cells.push(cur.trim());
  return cells;
}

const startsBlock = (line: string) => HEADING.test(line) || FENCE.test(line) || HR.test(line) || /^\s{0,3}>/.test(line) || LIST_ITEM.test(line);

function parseBlocks(lines: string[], ids: Map<string, number>): Block[] {
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    // HTML comments (whole lines) are notes for the author, not content.
    if (/^\s*<!--/.test(line)) {
      while (i < lines.length && !lines[i].includes('-->')) i++;
      i++;
      continue;
    }
    const fence = line.match(FENCE);
    if (fence) {
      const close = new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}\\s*$`);
      const body: string[] = [];
      i++;
      while (i < lines.length && !close.test(lines[i])) body.push(lines[i++]);
      i++;
      out.push({ t: 'code', lang: fence[2].toLowerCase(), v: body.join('\n') });
      continue;
    }
    const h = line.match(HEADING);
    if (h) {
      const c = parseInline(h[2]);
      const text = inlineText(c);
      let id = slugify(text);
      const n = ids.get(id) ?? 0;
      ids.set(id, n + 1);
      if (n) id = `${id}-${n}`;
      out.push({ t: 'heading', level: h[1].length, c, text, id });
      i++;
      continue;
    }
    if (HR.test(line)) {
      out.push({ t: 'hr' });
      i++;
      continue;
    }
    if (/^\s{0,3}>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && lines[i].trim() && (/^\s{0,3}>/.test(lines[i]) || !startsBlock(lines[i]))) {
        body.push(lines[i].replace(/^\s{0,3}>\s?/, ''));
        i++;
      }
      out.push({ t: 'quote', blocks: parseBlocks(body, ids) });
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      const head = splitRow(line);
      const align = splitRow(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : null));
      i += 2;
      const rows: Inline[][][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        const cells = splitRow(lines[i]);
        rows.push(head.map((_, k) => parseInline(cells[k] ?? '')));
        i++;
      }
      out.push({ t: 'table', head: head.map(parseInline), align, rows });
      continue;
    }
    const li = line.match(LIST_ITEM);
    if (li) {
      const ordered = /\d/.test(li[2]);
      const baseIndent = li[1].length;
      const items: Array<{ task: 'done' | 'doing' | 'open' | null; blocks: Block[] }> = [];
      while (i < lines.length) {
        const m = lines[i].match(LIST_ITEM);
        if (!m || m[1].length !== baseIndent || /\d/.test(m[2]) !== ordered) break;
        const contentIndent = baseIndent + m[2].length + Math.max(1, m[3].length);
        const body: string[] = [m[4]];
        i++;
        let blank = false;
        while (i < lines.length) {
          const l = lines[i];
          if (!l.trim()) {
            blank = true;
            body.push('');
            i++;
            continue;
          }
          const indent = l.match(/^\s*/)![0].length;
          const sibling = l.match(LIST_ITEM);
          if (sibling && sibling[1].length <= baseIndent) break;
          if (indent >= Math.min(contentIndent, baseIndent + 2)) {
            body.push(l.slice(Math.min(indent, contentIndent)));
            blank = false;
            i++;
            continue;
          }
          if (!blank && !startsBlock(l)) {
            body.push(l.trim()); // lazy continuation of the item's paragraph
            i++;
            continue;
          }
          break;
        }
        while (body.length && !body[body.length - 1].trim()) body.pop();
        let task: 'done' | 'doing' | 'open' | null = null;
        // [x] done, [~] / [-] / [/] doing (the plans' own convention), [ ] open.
        const tm = body[0]?.match(/^\[([ xX~\-/])\]\s+/);
        if (tm) {
          task = tm[1] === ' ' ? 'open' : /[xX]/.test(tm[1]) ? 'done' : 'doing';
          body[0] = body[0].slice(tm[0].length);
        }
        items.push({ task, blocks: parseBlocks(body, ids) });
      }
      out.push({ t: 'list', ordered, start: ordered ? parseInt(li[2], 10) || 1 : 1, items });
      continue;
    }
    // Paragraph: until a blank line or the start of another block.
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !(para.length && startsBlock(lines[i])) && !(lines[i].includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-'))) {
      para.push(lines[i].trim());
      i++;
    }
    if (!para.length) {
      para.push(lines[i].trim());
      i++;
    }
    const c: Inline[] = [];
    para.forEach((l, k) => {
      const hard = /( {2,}|\\)$/.test(lines[i - para.length + k] ?? '');
      c.push(...parseInline(l.replace(/\\$/, '')));
      if (k < para.length - 1) c.push(hard ? { t: 'br' } : { t: 'text', v: ' ' });
    });
    out.push({ t: 'para', c });
  }
  return out;
}

/** Strip leading frontmatter (---\n…\n---) — the sync reads it; the page doesn't show it. */
export function stripFrontmatter(md: string): string {
  return md.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
}

export function parseMarkdown(md: string): Block[] {
  return parseBlocks(stripFrontmatter(md).replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n'), new Map());
}

// ── the plan-page shape ──────────────────────────────────────────────────────

export interface PlanSection {
  id: string;
  title: string;
  blocks: Block[];
}

/**
 * The cairn-plan layout from a markdown plan: the first h1 is the page title
 * (dropped from the body), whatever comes before the first h2 is the lede, and
 * every h2 starts a section card (its id feeds the table of contents).
 */
export function planSections(blocks: Block[]): { title?: string; lede: Block[]; sections: PlanSection[] } {
  let title: string | undefined;
  const lede: Block[] = [];
  const sections: PlanSection[] = [];
  for (const b of blocks) {
    if (b.t === 'heading' && b.level === 1 && !title && !sections.length) {
      title = b.text;
      continue;
    }
    if (b.t === 'heading' && b.level <= 2) {
      sections.push({ id: b.id, title: b.text, blocks: [] });
      continue;
    }
    if (sections.length) sections[sections.length - 1].blocks.push(b);
    else lede.push(b);
  }
  return { title, lede, sections };
}
