import { describe, expect, it } from 'vitest';
import type { Item } from '../core/types.ts';
import { buildPrompt, KNOBS, resumeSeed, SHOW_SLIDE, SlideNumbering } from './prompt.ts';

const song: Item = {
  id: '01-amazing-grace',
  kind: 'song',
  title: 'Amazing Grace',
  arrangement: ['Verse 1', 'Chorus', 'Verse 1', 'Chorus'],
  cues: [
    {
      index: 0,
      label: 'Verse 1',
      text: 'Amazing grace how sweet the sound\nthat saved a wretch like me',
      match: 'verbatim',
    },
    { index: 1, label: 'Verse 1', text: 'I once was lost but now am found', match: 'verbatim' },
    // Slide 2 of the deck is disabled, so the deck's indices have a gap.
    { index: 3, label: 'Chorus', text: 'Through many dangers\ntoils and snares', match: 'verbatim' },
  ],
};

const sermon: Item = {
  id: '02-sermon',
  kind: 'sermon',
  title: 'The Light Has Come',
  notes: 'The preacher is Rev. Okafor. He often tells a story before the second point.',
  cues: [
    {
      index: 0,
      label: 'Intro',
      text: 'Why we fear the dark',
      match: 'semantic',
      display: 'THE LIGHT HAS COME',
    },
    {
      index: 1,
      label: '',
      text: 'The people walking in darkness have seen a great light',
      match: 'verbatim',
      reference: 'Isaiah 9:2',
    },
    {
      index: 2,
      label: 'Point 1',
      text: 'Light exposes and light heals',
      match: 'semantic',
      hint: 'after the reading',
    },
  ],
};

describe('slide numbering', () => {
  it('numbers slides from 1 in list order and maps back to deck indices, gaps included', () => {
    const numbering = new SlideNumbering(song);
    expect(numbering.count).toBe(3);
    expect([1, 2, 3].map((n) => numbering.toIndex(n))).toEqual([0, 1, 3]);
    expect([0, 1, 3].map((i) => numbering.toNumber(i))).toEqual([1, 2, 3]);
  });

  it('answers null for numbers and indices that are not in the list', () => {
    const numbering = new SlideNumbering(song);
    expect(numbering.toIndex(0)).toBeNull();
    expect(numbering.toIndex(4)).toBeNull();
    expect(numbering.toIndex(1.5)).toBeNull();
    expect(numbering.toIndex(Number.NaN)).toBeNull();
    expect(numbering.toNumber(2)).toBeNull(); // the disabled slide
    expect(numbering.toNumber(null)).toBeNull();
  });
});

describe('song prompt', () => {
  const { systemInstruction, tools } = buildPrompt(song, 'Sunday 27 December');

  it('sets the scene, the job and the fact that nobody is talking to the model', () => {
    expect(systemInstruction).toContain('slide operator at a live church service (Sunday 27 December)');
    expect(systemInstruction).toContain('singing "Amazing Grace"');
    expect(systemInstruction).toContain('Nobody is speaking to you and nobody can hear you.');
  });

  it('asks for the function call and the spoken number together by default', () => {
    expect(systemInstruction).toContain('1. Call show_slide with that slide number.');
    expect(systemInstruction).toContain('2. Say only the word "slide" and the number, like "slide 4".');
  });

  it('lists the slides by number with their section, one line each', () => {
    expect(systemInstruction).toContain(
      'slide 1 [Verse 1]: Amazing grace how sweet the sound / that saved a wretch like me',
    );
    expect(systemInstruction).toContain('slide 3 [Chorus]: Through many dangers / toils and snares');
    expect(systemInstruction).not.toMatch(/^slide 0\b/m);
    expect(systemInstruction).not.toMatch(/^slide 4\b/m);
  });

  it('presents the arrangement as a plan', () => {
    expect(systemInstruction).toContain(
      'EXPECTED ORDER (a plan; the singing is the truth): Verse 1, Chorus, Verse 1, Chorus',
    );
    expect(systemInstruction).toContain('Change early.');
  });

  it('declares one flat function tool in the documented shape', () => {
    expect(tools).toEqual([
      {
        type: 'function',
        name: SHOW_SLIDE,
        description: expect.stringContaining('Put a slide on the screen.'),
        parameters: {
          type: 'object',
          properties: {
            slide: { type: 'integer', description: 'The slide number from the list, 1 to 3.' },
            heard: { type: 'string', description: expect.any(String) },
          },
          required: ['slide'],
        },
      },
    ]);
  });

  it('adds no steering block unless one is asked for', () => {
    expect(systemInstruction).not.toContain('Model backchannel frequency');
    expect(systemInstruction).not.toContain('Model interruption frequency');
  });
});

describe('sermon prompt', () => {
  const { systemInstruction } = buildPrompt(sermon);

  it('uses the rules for speech and marks what is read aloud', () => {
    expect(systemInstruction).toContain('a speaker giving "The Light Has Come"');
    expect(systemInstruction).toContain('match the meaning, not the words');
    expect(systemInstruction).not.toContain('Change early.');
    expect(systemInstruction).toContain(
      'slide 2 (read aloud, Isaiah 9:2): The people walking in darkness have seen a great light',
    );
  });

  it('shows what the speaker says, any hint, and what the slide itself shows when that differs', () => {
    expect(systemInstruction).toContain(
      'slide 1 [Intro] (says): Why we fear the dark | the slide shows: THE LIGHT HAS COME',
    );
    expect(systemInstruction).toContain(
      'slide 3 [Point 1] (says): Light exposes and light heals (after the reading)',
    );
  });

  it('includes guidance for the item and no arrangement', () => {
    expect(systemInstruction).toContain('About this part of the service:\nThe preacher is Rev. Okafor.');
    expect(systemInstruction).not.toContain('EXPECTED ORDER');
  });
});

describe('profiles', () => {
  it('quiet asks for the function call alone and forbids speech', () => {
    const { systemInstruction } = buildPrompt(song, '', {
      style: 'quiet',
      backchannel: 'default',
      interruption: 'default',
    });
    expect(systemInstruction).toContain('Never speak');
    expect(systemInstruction).not.toContain('Say only the word "slide"');
  });

  it('appends the documented steering blocks verbatim, after everything else, backchannel first', () => {
    const { systemInstruction } = buildPrompt(song, '', {
      style: 'quiet',
      backchannel: 'low',
      interruption: 'high',
    });
    expect(systemInstruction.endsWith(`${KNOBS.backchannelLow}\n\n${KNOBS.interruptionHigh}`)).toBe(true);
    const slides = systemInstruction.indexOf('SLIDES');
    expect(systemInstruction.indexOf(KNOBS.backchannelLow)).toBeGreaterThan(slides);
  });

  it('says outright that speaking over the room is wanted, only when the interrupting block is used', () => {
    const over = 'Do not wait for a pause: nobody hears you.';
    expect(buildPrompt(song, '').systemInstruction).not.toContain(over);
    expect(
      buildPrompt(song, '', { style: 'callout', backchannel: 'default', interruption: 'low' })
        .systemInstruction,
    ).not.toContain(over);
    const high = buildPrompt(song, '', { style: 'callout', backchannel: 'default', interruption: 'high' });
    expect(high.systemInstruction).toContain(over);
    expect(high.systemInstruction.indexOf(over)).toBeLessThan(high.systemInstruction.indexOf('SLIDES'));
    expect(high.systemInstruction.endsWith(KNOBS.interruptionHigh)).toBe(true);
    // Asked never to speak, it is not also asked to speak over the room.
    expect(
      buildPrompt(song, '', { style: 'quiet', backchannel: 'default', interruption: 'high' })
        .systemInstruction,
    ).not.toContain(over);
  });

  it('keeps the exact punctuation Google publishes, the em dash included', () => {
    expect(KNOBS.interruptionLow).toContain('stalls—even');
    expect(KNOBS.backchannelLow.startsWith('Model backchannel frequency: LOW.\n- Do not emit')).toBe(true);
    expect(KNOBS.backchannelHigh).toContain('(1-3 words, <= 800ms)');
    expect(KNOBS.interruptionHigh.startsWith('Model interruption frequency: HIGH.\n- Engage as')).toBe(true);
  });
});

describe('resume seed', () => {
  it('says which slide is showing, or admits that it is not known', () => {
    expect(resumeSeed(7)).toBe(
      'You are joining partway through. Slide 7 is on the screen now. Carry on from there.',
    );
    expect(resumeSeed(null)).toContain('find the place');
  });
});
