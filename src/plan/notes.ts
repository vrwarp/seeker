/**
 * Manuscripts and speaker notes: what will be said, and where the slides change.
 *
 * Every format is read into the same thing, a list of `NoteBlock`s: one passage each, with the heading it had, the
 * slide it belongs to when the manuscript says, and whether it will be read as written or put in the speaker's own
 * words. `applyNotes` in `deck.ts` then lays the blocks over an item's cues.
 *
 * Rules shared by the text formats (Markdown, plain text, Word):
 *
 * - A passage that is one quotation from its first character to its last is a reading: `verbatim`. So is a
 *   Markdown blockquote, and so is a passage whose heading names a scripture reference, which is kept in
 *   `reference`. A reference straight after a quotation, `"..." (John 3:16)`, is kept the same way. Everything
 *   else is `semantic`.
 * - A heading that starts "Slide 3" says which slide the passage is for. People count slides from 1, so that is
 *   `index` 2; a manuscript that has a "Slide 0" is counting from 0 and is taken at its word. The "Slide 3:" is
 *   not part of the title.
 *
 * Ported from the Python `manuscript_parser.py`. What it got wrong is fixed: Markdown headings are kept (they were
 * thrown away), a `# Title` is the title (it used to become the first slide's text), Word paragraphs group into
 * blocks at empty paragraphs (every paragraph used to be its own block, whatever the comment said), XML passages
 * lose their indentation, and XML that is not well-formed is an error (it used to be read as plain text, tags and
 * all).
 */

import { extname } from 'node:path';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { unzipSync } from 'fflate';
import { z } from 'zod';
import type { MatchMode } from '../core/types.ts';
import { describeIssues, inContext, PlanError } from './errors.ts';
import { decodeText, parseYaml, readBytes, splitLines } from './text.ts';

/** One passage of a manuscript: what is said while one slide is up. */
export interface NoteBlock {
  /** What will be said. Empty when the manuscript has only a heading for this slide. */
  text: string;
  /** The passage's heading, when it has one. */
  title?: string;
  /** `verbatim` for a reading, `semantic` for what the speaker will put in their own words. */
  match: MatchMode;
  /** Scripture reference, when the passage is a reading and the manuscript names it. */
  reference?: string;
  /** The slide the passage belongs to, 0-based as the presenter numbers it, when the manuscript says. */
  index?: number;
}

/** A manuscript or a set of notes, read. */
export interface NotesDocument {
  title?: string;
  blocks: NoteBlock[];
}

// ---------------------------------------------------------------------------------------------------------
// Readings and references
// ---------------------------------------------------------------------------------------------------------

const BOOKS = [
  'Gen(?:esis)?|Ex(?:od(?:us)?)?|Lev(?:iticus)?|Num(?:bers)?|Deut(?:eronomy)?|Josh(?:ua)?|Judg(?:es)?|Ruth',
  'Sam(?:uel)?|K(?:in)?gs|Chr(?:on(?:icles)?)?|Ezra|Neh(?:emiah)?|Esth(?:er)?|Job|Ps(?:alms?|a|s)?',
  'Prov(?:erbs)?|Eccl(?:es(?:iastes)?)?|Song(?: of (?:Solomon|Songs))?|Isa(?:iah)?|Jer(?:emiah)?',
  'Lam(?:entations)?|Ezek(?:iel)?|Dan(?:iel)?|Hos(?:ea)?|Joel|Amos|Obad(?:iah)?|Jonah|Mic(?:ah)?|Nah(?:um)?',
  'Hab(?:akkuk)?|Zeph(?:aniah)?|Hag(?:gai)?|Zech(?:ariah)?|Mal(?:achi)?|Matt(?:hew)?|Mt|Mark|Mk|Luke|Lk',
  'John|Jn|Acts|Rom(?:ans)?|Cor(?:inthians)?|Gal(?:atians)?|Eph(?:esians)?|Phil(?:ippians)?|Col(?:ossians)?',
  'Thess(?:alonians)?|Tim(?:othy)?|Titus|Philemon|Phlm|Heb(?:rews)?|James|Jas|Pet(?:er)?|Jude|Rev(?:elation)?',
].join('|');
const DASH = '[-\\u2013\\u2014]';
// Book, chapter, then either verses ("3:16", "3:16-17", "3:16-4:2", "3:16, 18") or nothing more. A bare chapter
// only counts when the title does not run on, so "Mark 2 Things to Remember" is not the second chapter of Mark.
const REFERENCE = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:(?:[1-3]|I{1,3}|First|Second|Third)\\s*)?(?:${BOOKS})\\.?\\s+\\d{1,3}(?:` +
    `\\s*:\\s*\\d{1,3}[a-c]?(?:\\s*${DASH}\\s*\\d{1,3}(?:\\s*:\\s*\\d{1,3})?[a-c]?)?(?:\\s*,\\s*\\d{1,3}(?:\\s*${DASH}\\s*\\d{1,3})?)*(?!\\d)` +
    `|(?:\\s*${DASH}\\s*\\d{1,3})?(?=\\s*(?:[)\\]:;,.]|${DASH}|$))` +
    ')',
  'iu',
);

/** The first scripture reference in the text ("John 3:16", "1 Cor. 13:4-7", "Psalm 23"), as written. */
export function findScriptureReference(text: string): string | undefined {
  const match = REFERENCE.exec(text);
  if (!match) return undefined;
  return match[0]
    .replace(/\s+/g, ' ')
    .replace(/ ?: ?/g, ':')
    .replace(new RegExp(`(\\d) ?(${DASH}) ?(\\d)`, 'g'), '$1$2$3')
    .trim();
}

// Opening quotation mark to the mark that closes it.
const QUOTES: Readonly<Record<string, string>> = {
  '"': '"',
  '\u201c': '\u201d',
  '\u00ab': '\u00bb',
  '\u201e': '\u201c',
};

/**
 * Whether the whole passage is one quotation, and the reference given after it, if any. `"A," he said, "B."`
 * opens and closes twice, so it is the speaker's own telling, not a reading.
 */
function readQuotation(text: string): { quoted: boolean; reference?: string } {
  const passage = text.trim();
  const open = passage[0] ?? '';
  const close = QUOTES[open];
  if (!close) return { quoted: false };
  const end = passage.lastIndexOf(close);
  if (end < 1) return { quoted: false };

  let depth = 0;
  for (const character of passage.slice(1, end)) {
    if (character === close) {
      if (depth === 0) return { quoted: false };
      depth -= 1;
    } else if (character === open) {
      depth += 1;
    }
  }

  // A full stop after the closing mark is still the end of the quotation.
  const after = passage.slice(end + 1).replace(/^[\s.,;:!?]+/, '');
  if (!after) return { quoted: true };
  // Only a reference may follow, with room for brackets and a translation: `(John 3:16, ESV)`.
  const reference = findScriptureReference(after);
  if (!reference || after.length > reference.length + 16) return { quoted: false };
  return { quoted: true, reference };
}

// ---------------------------------------------------------------------------------------------------------
// From passages to blocks
// ---------------------------------------------------------------------------------------------------------

/** A passage before it is classified. */
interface Draft {
  heading?: string;
  text: string;
  /** True for a Markdown blockquote: a reading by construction. */
  quoted?: boolean;
}

const SLIDE_HEADING = /^slide\s*#?\s*(\d{1,3})\s*(?:[:.)\u2013\u2014-]+\s*)?(.*)$/i;

function readHeading(heading: string | undefined): { title?: string; slide?: number } {
  if (heading === undefined) return {};
  const text = heading.replace(/\s+/g, ' ').trim();
  const slide = SLIDE_HEADING.exec(text);
  if (slide) return { slide: Number(slide[1]), title: slide[2]?.trim() || undefined };
  return { title: text || undefined };
}

function finishBlocks(drafts: readonly Draft[]): NoteBlock[] {
  const headings = drafts.map((draft) => readHeading(draft.heading));
  const countFrom = headings.some((heading) => heading.slide === 0) ? 0 : 1;
  return drafts.map((draft, at) => {
    const { title, slide } = headings[at] ?? {};
    const named = title ? findScriptureReference(title) : undefined;
    const quotation = readQuotation(draft.text);
    // A blockquote often ends with its source on a line of its own: "— John 3:16".
    const lastLine = draft.text.slice(draft.text.lastIndexOf('\n') + 1).trim();
    const credited =
      draft.quoted && /^[(\u2013\u2014-]/.test(lastLine) ? findScriptureReference(lastLine) : undefined;
    const reference = named ?? quotation.reference ?? credited;

    const block: NoteBlock = {
      text: draft.text,
      match: named || draft.quoted || quotation.quoted ? 'verbatim' : 'semantic',
    };
    if (title) block.title = title;
    if (reference) block.reference = reference;
    if (slide !== undefined) block.index = slide - countFrom;
    return block;
  });
}

function withTitle(title: string | undefined, blocks: NoteBlock[]): NotesDocument {
  return title ? { title, blocks } : { blocks };
}

// ---------------------------------------------------------------------------------------------------------
// Markdown and plain text
// ---------------------------------------------------------------------------------------------------------

function markdownDocument(text: string): NotesDocument {
  let title: string | undefined;
  const drafts: Draft[] = [];
  let heading: string | undefined;
  let lines: string[] = [];

  const close = (): void => {
    const body = lines.join('\n').trim();
    // A heading is a block even with nothing under it: its slide still exists. Loose text needs words.
    if (heading !== undefined || body) drafts.push(markdownDraft(heading, body));
    heading = undefined;
    lines = [];
  };

  for (const line of splitLines(text)) {
    const top = /^#\s+(.*)$/.exec(line);
    if (top && title === undefined) {
      title = stripClosingHashes(top[1] ?? '') || undefined;
      continue;
    }
    const section = /^##\s+(.*)$/.exec(line);
    if (section) {
      close();
      heading = stripClosingHashes(section[1] ?? '');
    } else if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      close();
    } else {
      lines.push(line.trimEnd());
    }
  }
  close();
  return withTitle(title, finishBlocks(drafts));
}

/** "## Welcome ##" is the heading "Welcome". */
function stripClosingHashes(heading: string): string {
  return heading.replace(/\s+#+\s*$/, '').trim();
}

function markdownDraft(heading: string | undefined, body: string): Draft {
  const lines = body.split('\n');
  const quoted = body !== '' && lines.every((line) => !line.trim() || /^\s*>/.test(line));
  const text = quoted
    ? lines
        .map((line) => line.replace(/^\s*>\s?/, ''))
        .join('\n')
        .trim()
    : body;
  return { heading, text, quoted };
}

/**
 * Read a Markdown manuscript. Blocks are split on `## ` headings and on `---` rules; each heading becomes its
 * block's `title`. A heading always makes a block, even with nothing under it; text outside any heading makes one
 * only when it has words. The first `# ` heading is the document's title, not a block. See the rules at the top
 * for readings and for "Slide 3" headings.
 */
export function parseMarkdownNotes(text: string): NoteBlock[] {
  return markdownDocument(text).blocks;
}

/** Read plain text: one block per paragraph, paragraphs being separated by blank lines. */
export function parsePlainNotes(text: string): NoteBlock[] {
  const drafts: Draft[] = [];
  let lines: string[] = [];
  for (const line of [...splitLines(text), '']) {
    if (line.trim()) {
      lines.push(line.trimEnd());
    } else if (lines.length > 0) {
      drafts.push({ text: lines.join('\n').trim() });
      lines = [];
    }
  }
  return finishBlocks(drafts);
}

// ---------------------------------------------------------------------------------------------------------
// XML, as much of it as a manuscript or a Word file needs
// ---------------------------------------------------------------------------------------------------------

interface XmlElement {
  name: string;
  attributes: Readonly<Record<string, string>>;
  children: XmlNode[];
}
/** An element, or a run of text with its entities already decoded. */
type XmlNode = XmlElement | string;

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** The five entities XML defines and numeric character references; any other `&name;` is left as written. */
function decodeEntities(text: string): string {
  return text.replace(/&(#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos);/g, (whole, body: string) => {
    if (!body.startsWith('#')) return ENTITIES[body] ?? whole;
    const code = /^#[xX]/.test(body)
      ? Number.parseInt(body.slice(2), 16)
      : Number.parseInt(body.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** fast-xml-parser's ordered output as a plain tree. */
function toNodes(raw: unknown): XmlNode[] {
  if (!Array.isArray(raw)) return [];
  const nodes: XmlNode[] = [];
  for (const entry of raw as unknown[]) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as Record<string, unknown>;
    for (const [key, value] of Object.entries(record)) {
      if (key === ':@' || key.startsWith('?')) continue;
      if (key === '#text') {
        nodes.push(decodeEntities(String(value)));
      } else if (key === '#cdata') {
        // A CDATA section is literal: "&amp;" inside it is five characters.
        for (const part of Array.isArray(value) ? (value as unknown[]) : []) {
          const literal = (part as Record<string, unknown> | null)?.['#text'];
          if (literal !== undefined) nodes.push(String(literal));
        }
      } else {
        const attributes: Record<string, string> = {};
        for (const [name, text] of Object.entries((record[':@'] ?? {}) as Record<string, unknown>)) {
          attributes[name] = decodeEntities(String(text));
        }
        nodes.push({ name: key, attributes, children: toNodes(value) });
      }
    }
  }
  return nodes;
}

/**
 * Parse a document into its root element. The parser is forgiving by design, so with `strict` the text is first
 * checked for being well-formed; without it, the caller checks that the tree is what it expected.
 */
function parseXml(source: string, strict: boolean): XmlElement {
  const text = source.replace(/^\ufeff/, '').trimStart();
  if (strict) {
    const verdict = XMLValidator.validate(text);
    if (verdict !== true) {
      // Lines are counted in the file as the person sees it, blank lines at the top included.
      const skipped = source.slice(0, source.length - text.length).split('\n').length - 1;
      const { msg, line, col } = verdict.err;
      throw new PlanError(`malformed XML: ${msg} (line ${line + skipped}${col ? `, column ${col}` : ''})`);
    }
  }
  let parsed: unknown;
  try {
    parsed = new XMLParser({
      preserveOrder: true,
      ignoreAttributes: false,
      attributeNamePrefix: '',
      // Whitespace matters in Word text, and "007" is not a number.
      trimValues: false,
      parseTagValue: false,
      // Entities are decoded in `toNodes`, in one pass, so "&amp;#65;" stays "&#65;" and a DOCTYPE cannot
      // define entities that expand without limit.
      processEntities: false,
      cdataPropName: '#cdata',
      maxNestedTags: 512,
    }).parse(text);
  } catch (error) {
    throw new PlanError(`malformed XML: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
  const roots = toNodes(parsed).filter((node): node is XmlElement => typeof node !== 'string');
  const [root] = roots;
  if (!root) throw new PlanError('malformed XML: there is no root element');
  if (roots.length > 1)
    throw new PlanError(`malformed XML: more than one root element (<${root.name}> and <${roots[1]?.name}>)`);
  return root;
}

function elements(parent: XmlElement, name: string): XmlElement[] {
  return parent.children.filter((node): node is XmlElement => typeof node !== 'string' && node.name === name);
}

function textOf(node: XmlNode): string {
  return typeof node === 'string' ? node : node.children.map(textOf).join('');
}

// ---------------------------------------------------------------------------------------------------------
// Seeker's own manuscript XML
// ---------------------------------------------------------------------------------------------------------

/** A passage as written between tags: the indentation the writer added is not part of it. */
function passage(element: XmlElement | undefined): string {
  if (!element) return '';
  return splitLines(textOf(element))
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function manuscriptDocument(xml: string): NotesDocument {
  const root = parseXml(xml, true);
  if (root.name !== 'presentation_manuscript') {
    throw new PlanError(
      `not a manuscript: the document is a <${root.name}>, not a <presentation_manuscript>`,
    );
  }
  const problems: string[] = [];
  const indexOf = (element: XmlElement, where: string): number => {
    const raw = element.attributes['index']?.trim();
    if (raw !== undefined && /^\d+$/.test(raw)) return Number(raw);
    problems.push(
      raw === undefined
        ? `${where} has no index`
        : `${where} has index "${raw}", which is not a slide number`,
    );
    return 0;
  };
  const blocks: NoteBlock[] = [];

  const scripture = elements(root, 'scripture_blocks');
  const exposition = elements(root, 'exposition_blocks');
  if (scripture.length > 0 || exposition.length > 0) {
    // Version 1.1: readings and exposition are listed apart, each block saying which slide it is for.
    scripture
      .flatMap((group) => elements(group, 'block'))
      .forEach((element, at) => {
        const block: NoteBlock = { text: passage(elements(element, 'verbatim_text')[0]), match: 'verbatim' };
        const reference = element.attributes['reference']?.trim();
        if (reference) block.reference = reference;
        block.index = indexOf(element, `<block> ${at + 1} of <scripture_blocks>`);
        blocks.push(block);
      });
    exposition
      .flatMap((group) => elements(group, 'block'))
      .forEach((element, at) => {
        blocks.push({
          text: passage(elements(element, 'expected_content')[0]),
          match: 'semantic',
          index: indexOf(element, `<block> ${at + 1} of <exposition_blocks>`),
        });
      });
  } else {
    // Version 1.0: one <slide_block> per slide. A song's are its lyrics.
    const match: MatchMode = root.attributes['type'] === 'song' ? 'verbatim' : 'semantic';
    elements(root, 'slide_block').forEach((element, at) => {
      const block: NoteBlock = { text: passage(elements(element, 'expected_content')[0]), match };
      const label = element.attributes['section_label']?.trim();
      if (label) block.title = label;
      block.index = indexOf(element, `<slide_block> ${at + 1}`);
      blocks.push(block);
    });
  }
  if (problems.length > 0) throw new PlanError(problems);

  // Stable, so two blocks for one slide keep the order they were written in.
  blocks.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  return withTitle(root.attributes['title']?.trim(), blocks);
}

/**
 * Read a manuscript in Seeker's XML, in either shape the Python wrote: version 1.0,
 * `<presentation_manuscript><slide_block index section_label><expected_content>`, and version 1.1, with
 * `<scripture_blocks><block index reference><verbatim_text>` (readings, `verbatim`) beside
 * `<exposition_blocks><block index><expected_content>` (`semantic`). Every block carries its `index`, and the
 * blocks come back sorted by it. A `section_label` becomes the block's `title`.
 *
 * Throws a `PlanError` when the XML is not well-formed, when it is not a manuscript, or when a block has no
 * usable index.
 */
export function parseManuscriptXml(xml: string): NoteBlock[] {
  return manuscriptDocument(xml).blocks;
}

// ---------------------------------------------------------------------------------------------------------
// Word
// ---------------------------------------------------------------------------------------------------------

// Not the document's current text: the fallback copy of a text box, tracked deletions and moves, field codes.
const NOT_TEXT = new Set([
  'mc:Fallback',
  'w:del',
  'w:moveFrom',
  'w:pPr',
  'w:rPr',
  'w:instrText',
  'w:delText',
]);

/** A paragraph's text; null marks a boundary that is not a paragraph (the edge of a table cell). */
type WordParagraph = { style: string; text: string } | null;

function paragraphText(nodes: readonly XmlNode[]): string {
  let text = '';
  for (const node of nodes) {
    // Text outside <w:t> is the file's own indentation.
    if (typeof node === 'string') continue;
    if (node.name === 'w:t') {
      const run = node.children.map(textOf).join('');
      // Word drops the spaces around a run unless the run says to keep them.
      text += node.attributes['xml:space'] === 'preserve' ? run : run.replace(/\s+/g, ' ').trim();
    } else if (node.name === 'w:tab' || node.name === 'w:ptab') {
      text += '\t';
    } else if (node.name === 'w:br' || node.name === 'w:cr') {
      text += '\n';
    } else if (node.name === 'w:noBreakHyphen') {
      text += '-';
    } else if (node.name !== 'w:p' && !NOT_TEXT.has(node.name)) {
      // A <w:p> in here is a text box's paragraph, which is collected as a paragraph of its own.
      text += paragraphText(node.children);
    }
  }
  return text;
}

function collectParagraphs(nodes: readonly XmlNode[], out: WordParagraph[]): void {
  for (const node of nodes) {
    if (typeof node === 'string' || node.name === 'mc:Fallback') continue;
    // A table cell is a box of its own: its text joins neither what is before it nor what is after.
    if (node.name === 'w:tc') out.push(null);
    if (node.name === 'w:p') {
      const properties = elements(node, 'w:pPr')[0];
      const style = (properties && elements(properties, 'w:pStyle')[0]?.attributes['w:val']) ?? '';
      out.push({ style, text: paragraphText(node.children).trim() });
    }
    collectParagraphs(node.children, out);
    if (node.name === 'w:tc') out.push(null);
  }
}

function wordDocument(bytes: Uint8Array): NotesDocument {
  let part: Uint8Array | undefined;
  try {
    part = unzipSync(bytes, { filter: (file) => file.name === 'word/document.xml' })['word/document.xml'];
  } catch (error) {
    throw new PlanError('not a Word document: the file is not a .docx archive', { cause: error });
  }
  if (!part) throw new PlanError('not a Word document: there is no word/document.xml inside');
  const root = parseXml(decodeText(part), false);
  const body = root.name === 'w:document' ? elements(root, 'w:body')[0] : undefined;
  if (!body) throw new PlanError('not a Word document: word/document.xml has no document body');

  const paragraphs: WordParagraph[] = [];
  collectParagraphs(body.children, paragraphs);

  let title: string | undefined;
  const drafts: Draft[] = [];
  let heading: string | undefined;
  let lines: string[] = [];
  let open = false;
  const close = (): void => {
    if (open) drafts.push({ heading, text: lines.join('\n') });
    heading = undefined;
    lines = [];
    open = false;
  };

  for (const paragraph of paragraphs) {
    if (!paragraph?.text) {
      // The empty paragraph people leave under a heading does not cut the heading off from its text.
      if (paragraph && heading !== undefined && lines.length === 0) continue;
      close();
    } else if (title === undefined && /^title$/i.test(paragraph.style)) {
      title = paragraph.text.replace(/\s+/g, ' ');
    } else if (/^heading/i.test(paragraph.style)) {
      close();
      heading = paragraph.text;
      open = true;
    } else {
      lines.push(paragraph.text);
      open = true;
    }
  }
  close();
  return withTitle(title, finishBlocks(drafts));
}

/**
 * Read a Word manuscript (.docx). Consecutive paragraphs with text form one block, and an empty paragraph ends
 * it; so does the end of a table cell. A paragraph in a heading style (`Heading 1`, `Heading 2`, ...) starts a
 * new block and is its `title`. A paragraph in the `Title` style is the document's title, not a block. Tabs and
 * line breaks inside a paragraph are kept; tracked deletions are not text.
 *
 * Throws a `PlanError` when the bytes are not a .docx.
 */
export function parseDocxNotes(bytes: Uint8Array): NoteBlock[] {
  return wordDocument(bytes).blocks;
}

// ---------------------------------------------------------------------------------------------------------
// Structured notes (YAML or JSON)
// ---------------------------------------------------------------------------------------------------------

const StructuredNotes = z.strictObject({
  title: z.string().optional(),
  blocks: z.array(
    z.strictObject({
      content: z.string(),
      index: z.number().int().min(0).optional(),
      type: z.enum(['scripture', 'exposition', 'standard']).optional(),
      reference: z.string().optional(),
      title: z.string().optional(),
    }),
  ),
});

const STRUCTURED_WORDING = {
  nouns: { blocks: 'block' },
  fields: ['title', 'blocks', 'content', 'index', 'type', 'reference'],
};

function structuredDocument(data: unknown): NotesDocument {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new PlanError(
      'structured notes must be a set of named fields with a `blocks` list, each block having `content`',
    );
  }
  const result = StructuredNotes.safeParse(data);
  if (!result.success) throw new PlanError(describeIssues(result.error.issues, data, STRUCTURED_WORDING));
  const blocks = result.data.blocks.map((entry) => {
    // A block that names its reference is a reading unless it says otherwise.
    const reading = entry.type === 'scripture' || (entry.type === undefined && entry.reference !== undefined);
    const block: NoteBlock = { text: entry.content.trim(), match: reading ? 'verbatim' : 'semantic' };
    if (entry.title?.trim()) block.title = entry.title.trim();
    if (entry.reference?.trim()) block.reference = entry.reference.trim();
    if (entry.index !== undefined) block.index = entry.index;
    return block;
  });
  return withTitle(result.data.title?.trim(), blocks);
}

/**
 * Read notes that are already structured, as parsed YAML or JSON:
 *
 *     title: The Prodigal Father        # optional
 *     blocks:
 *       - content: Good morning, church.
 *       - content: For God so loved the world...
 *         type: scripture               # scripture (read as written), exposition or standard (paraphrased)
 *         reference: John 3:16          # optional
 *         index: 3                      # optional: the slide, 0-based
 *         title: Main Scripture         # optional
 *
 * Blocks keep the order they are written in. Throws a `PlanError` that names each field that is wrong.
 */
export function parseStructuredNotes(data: unknown): NoteBlock[] {
  return structuredDocument(data).blocks;
}

// ---------------------------------------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------------------------------------

// Formats that open as text and yield rubbish.
const NOT_READABLE = new Set(['.doc', '.pdf', '.rtf', '.odt', '.pages']);

/**
 * Load a manuscript or notes file, choosing the parser by extension: `.md` and `.markdown` Markdown, `.docx` Word,
 * `.yaml`, `.yml` and `.json` structured notes, `.xml` Seeker's manuscript XML, and anything else plain text
 * (`.txt`). Formats that cannot be read as text (`.doc`, `.pdf`, `.rtf`, `.odt`, `.pages`) are refused rather than
 * read as rubbish.
 *
 * Every failure is a `PlanError` that starts with the file's path.
 */
export async function loadNotes(path: string): Promise<NotesDocument> {
  const extension = extname(path).toLowerCase();
  if (NOT_READABLE.has(extension)) {
    throw new PlanError(`${path}: ${extension} files cannot be read; save the notes as .docx, .md or .txt`);
  }
  const bytes = await readBytes(path);
  try {
    if (extension === '.docx') return wordDocument(bytes);
    const text = decodeText(bytes);
    if (extension === '.md' || extension === '.markdown') return markdownDocument(text);
    if (extension === '.xml') return manuscriptDocument(text);
    if (extension === '.yaml' || extension === '.yml') return structuredDocument(parseYaml(text));
    if (extension === '.json') return structuredDocument(parseJson(text));
    return { blocks: parsePlainNotes(text) };
  } catch (error) {
    throw inContext(path, error);
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new PlanError(`not valid JSON: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
}
