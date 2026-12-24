import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  findScriptureReference,
  loadNotes,
  parseDocxNotes,
  parseManuscriptXml,
  parseMarkdownNotes,
  parsePlainNotes,
  parseStructuredNotes,
} from './notes.ts';

// Scripture is quoted from the King James Version, which is in the public domain.
const JOHN = 'For God so loved the world, that he gave his only begotten Son.';

describe('scripture references', () => {
  it('finds a reference in a heading', () => {
    expect(findScriptureReference('Main Scripture (John 3:16)')).toBe('John 3:16');
    expect(findScriptureReference('Reading: 1 Corinthians 13:4-7')).toBe('1 Corinthians 13:4-7');
    expect(findScriptureReference('Isaiah 9:2, 6')).toBe('Isaiah 9:2, 6');
    expect(findScriptureReference('Psalm 23')).toBe('Psalm 23');
  });

  it('does not see one where there is none', () => {
    expect(findScriptureReference('Welcome')).toBeUndefined();
    expect(findScriptureReference('Mark 2 Things to Remember')).toBeUndefined();
    expect(findScriptureReference('Point 3: grace')).toBeUndefined();
  });
});

describe('Markdown manuscripts', () => {
  const manuscript = `# The Light Has Come

## Slide 1: Welcome
Welcome everyone to our service today.

---

## Slide 2: Opening Prayer
Let us pray.

## Slide 3: Main Scripture (John 3:16)
"${JOHN}"

## Slide 4: Why it matters
> ${JOHN}

## Closing
Thank you for joining us today.
`;

  it('splits on headings and rules, keeps the headings, and says which slide each passage is for', () => {
    const blocks = parseMarkdownNotes(manuscript);
    expect(blocks.map((block) => block.title)).toEqual([
      'Welcome',
      'Opening Prayer',
      'Main Scripture (John 3:16)',
      'Why it matters',
      'Closing',
    ]);
    // People count slides from 1; the presenter from 0.
    expect(blocks.map((block) => block.index)).toEqual([0, 1, 2, 3, undefined]);
    expect(blocks[0]!.text).toBe('Welcome everyone to our service today.');
  });

  it('marks readings as verbatim: a quotation, a blockquote, a heading with a reference', () => {
    const blocks = parseMarkdownNotes(manuscript);
    expect(blocks.map((block) => block.match)).toEqual([
      'semantic',
      'semantic',
      'verbatim',
      'verbatim',
      'semantic',
    ]);
    expect(blocks[2]).toMatchObject({ reference: 'John 3:16', match: 'verbatim' });
    expect(blocks[2]!.text).toContain('For God so loved the world');
    expect(blocks[3]!.text).toBe(JOHN);
  });

  it('takes a manuscript that counts slides from 0 at its word', () => {
    const blocks = parseMarkdownNotes('## Slide 0: Title\nHello\n\n## Slide 1: Next\nMore');
    expect(blocks.map((block) => block.index)).toEqual([0, 1]);
  });

  it('keeps text before the first heading only when there is some', () => {
    expect(parseMarkdownNotes('Opening words.\n\n## Point 1\nFirst.').map((block) => block.text)).toEqual([
      'Opening words.',
      'First.',
    ]);
    expect(parseMarkdownNotes('\n\n## Point 1\nFirst.')).toHaveLength(1);
    expect(parseMarkdownNotes('')).toEqual([]);
  });
});

describe('plain text notes', () => {
  it('makes a block of each paragraph', () => {
    const blocks = parsePlainNotes(
      `Welcome everyone.\nGood to see you.\n\n\n"${JOHN}" (John 3:16)\n\nGo in peace.`,
    );
    expect(blocks.map((block) => block.text.split('\n')[0])).toEqual([
      'Welcome everyone.',
      expect.stringContaining('For God so loved'),
      'Go in peace.',
    ]);
    expect(blocks.map((block) => block.match)).toEqual(['semantic', 'verbatim', 'semantic']);
    expect(blocks[1]!.reference).toBe('John 3:16');
  });
});

describe('Word manuscripts', () => {
  const paragraph = (text: string, style?: string) =>
    `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  const docx = (body: string) =>
    zipSync({
      '[Content_Types].xml': strToU8('<Types/>'),
      'word/document.xml': strToU8(
        `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
      ),
    });

  it('groups paragraphs into blocks at empty paragraphs, and starts a block at each heading', () => {
    const blocks = parseDocxNotes(
      docx(
        [
          paragraph('Introduction', 'Heading1'),
          paragraph('Why we fear the dark.'),
          paragraph('A story about the hall light.'),
          '<w:p/>',
          paragraph('Light shows what is there.'),
          paragraph('Reading: Isaiah 9:2', 'Heading2'),
          paragraph('The people that walked in darkness have seen a great light.'),
        ].join(''),
      ),
    );
    expect(blocks.map((block) => block.title)).toEqual(['Introduction', undefined, 'Reading: Isaiah 9:2']);
    expect(blocks[0]!.text).toBe('Why we fear the dark.\nA story about the hall light.');
    expect(blocks[1]!.text).toBe('Light shows what is there.');
    expect(blocks[2]).toMatchObject({ match: 'verbatim', reference: 'Isaiah 9:2' });
  });

  it('reads runs, tabs, line breaks and entities', () => {
    const blocks = parseDocxNotes(
      docx(
        '<w:p><w:r><w:t xml:space="preserve">Grace </w:t></w:r><w:r><w:t>&amp; peace</w:t><w:tab/><w:t>to you</w:t><w:br/><w:t>all</w:t></w:r></w:p>',
      ),
    );
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.text.replace(/\s+/g, ' ')).toBe('Grace & peace to you all');
  });

  it('says so when the file is not a Word document', () => {
    expect(() => parseDocxNotes(strToU8('not a zip'))).toThrow();
    expect(() => parseDocxNotes(zipSync({ 'other.txt': strToU8('x') }))).toThrow(/document/i);
  });
});

describe('structured notes', () => {
  it('reads the YAML or JSON shape, with scripture and exposition blocks', () => {
    const blocks = parseStructuredNotes({
      title: 'Sermon',
      blocks: [
        { content: 'Welcome.' },
        { content: JOHN, type: 'scripture', reference: 'John 3:16', index: 3 },
        { content: 'What this means.', type: 'exposition' },
      ],
    });
    expect(blocks).toEqual([
      { text: 'Welcome.', match: 'semantic' },
      { text: JOHN, match: 'verbatim', reference: 'John 3:16', index: 3 },
      { text: 'What this means.', match: 'semantic' },
    ]);
  });

  it('explains what is wrong with a bad shape', () => {
    expect(() => parseStructuredNotes({ blocks: [{ text: 'no content field' }] })).toThrow(/content/);
    expect(() => parseStructuredNotes({ title: 'no blocks' })).toThrow(/blocks/);
    expect(() => parseStructuredNotes('just a string')).toThrow();
  });
});

describe('XML manuscripts written by the Python version', () => {
  it('reads the plain shape with section labels', () => {
    const blocks = parseManuscriptXml(`<presentation_manuscript type="song">
  <slide_block index="1" section_label="Chorus">
    <expected_content>
      This is my story
      this is my song
    </expected_content>
  </slide_block>
  <slide_block index="0" section_label="Verse 1">
    <expected_content>Blessed assurance</expected_content>
  </slide_block>
</presentation_manuscript>`);
    expect(blocks.map((block) => block.index)).toEqual([0, 1]);
    expect(blocks[0]).toMatchObject({ text: 'Blessed assurance', title: 'Verse 1' });
    expect(blocks[1]!.text).toBe('This is my story\nthis is my song');
  });

  it('reads scripture and exposition blocks as verbatim and semantic, sorted by slide', () => {
    const blocks = parseManuscriptXml(`<presentation_manuscript>
  <scripture_blocks>
    <block index="2" reference="John 3:16"><verbatim_text>${JOHN}</verbatim_text></block>
  </scripture_blocks>
  <exposition_blocks>
    <block index="1"><expected_content>Why love costs something.</expected_content></block>
    <block index="0"><expected_content>Welcome &amp; introduction.</expected_content></block>
  </exposition_blocks>
</presentation_manuscript>`);
    expect(blocks).toEqual([
      { text: 'Welcome & introduction.', match: 'semantic', index: 0 },
      { text: 'Why love costs something.', match: 'semantic', index: 1 },
      { text: JOHN, match: 'verbatim', reference: 'John 3:16', index: 2 },
    ]);
  });

  it('refuses XML that is not well formed instead of reading it as text', () => {
    expect(() => parseManuscriptXml('<presentation_manuscript><slide_block>')).toThrow();
    expect(() => parseManuscriptXml('plain words')).toThrow();
  });
});

describe('loadNotes', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'seeker-notes-'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('picks the parser by extension and returns the document title', async () => {
    await writeFile(join(dir, 'sermon.md'), '# The Light Has Come\n\n## Point 1\nLight reveals.\n');
    await writeFile(join(dir, 'sermon.txt'), 'First paragraph.\n\nSecond paragraph.');
    await writeFile(
      join(dir, 'sermon.yaml'),
      'title: From YAML\nblocks:\n  - content: One\n  - content: Two\n',
    );
    await writeFile(join(dir, 'sermon.json'), JSON.stringify({ blocks: [{ content: 'Only' }] }));

    const markdown = await loadNotes(join(dir, 'sermon.md'));
    expect(markdown.title).toBe('The Light Has Come');
    expect(markdown.blocks).toEqual([{ text: 'Light reveals.', title: 'Point 1', match: 'semantic' }]);
    expect((await loadNotes(join(dir, 'sermon.txt'))).blocks).toHaveLength(2);
    expect(await loadNotes(join(dir, 'sermon.yaml'))).toMatchObject({ title: 'From YAML' });
    expect((await loadNotes(join(dir, 'sermon.json'))).blocks).toHaveLength(1);
  });

  it('names the file when it cannot be read', async () => {
    await expect(loadNotes(join(dir, 'missing.md'))).rejects.toThrow(/missing\.md/);
  });
});
