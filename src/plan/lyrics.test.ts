import { describe, expect, it } from 'vitest';
import { parseLyrics } from './lyrics.ts';

// Public-domain texts only: "Amazing Grace" (John Newton, 1779) and "Blessed Assurance" (Fanny Crosby, 1873).
const texts = (lyrics: ReturnType<typeof parseLyrics>) => lyrics.cues.map((cue) => cue.text);
const labels = (lyrics: ReturnType<typeof parseLyrics>) => lyrics.cues.map((cue) => cue.label);

describe('section headers', () => {
  it('reads bracketed headers and makes a slide of each stanza', () => {
    const lyrics = parseLyrics(`[Verse 1]
Amazing grace how sweet the sound
That saved a wretch like me

I once was lost but now am found
Was blind but now I see

[Verse 2]
'Twas grace that taught my heart to fear
And grace my fears relieved
`);
    expect(lyrics.cues).toEqual([
      {
        index: 0,
        label: 'Verse 1',
        text: 'Amazing grace how sweet the sound\nThat saved a wretch like me',
        match: 'verbatim',
      },
      {
        index: 1,
        label: 'Verse 1',
        text: 'I once was lost but now am found\nWas blind but now I see',
        match: 'verbatim',
      },
      {
        index: 2,
        label: 'Verse 2',
        text: "'Twas grace that taught my heart to fear\nAnd grace my fears relieved",
        match: 'verbatim',
      },
    ]);
    expect(lyrics.sections).toEqual(['Verse 1', 'Verse 2']);
  });

  it('accepts the other ways headers are written', () => {
    const lyrics = parseLyrics(`Verse 1:
Blessed assurance Jesus is mine

CHORUS
This is my story this is my song

Pre-Chorus 2
Perfect submission perfect delight

(Bridge)
Watching and waiting looking above

Tag
Filled with His goodness lost in His love
`);
    expect(labels(lyrics)).toEqual(['Verse 1', 'Chorus', 'Pre-Chorus 2', 'Bridge', 'Tag']);
    expect(lyrics.sections).toEqual(['Verse 1', 'Chorus', 'Pre-Chorus 2', 'Bridge', 'Tag']);
  });

  it('drops who sings a section, and reads a header that carries its first line', () => {
    const lyrics = parseLyrics(`[Verse 1: Sam]
Blessed assurance Jesus is mine

Refrain: This is my story this is my song
Praising my Savior all the day long
`);
    expect(labels(lyrics)).toEqual(['Verse 1', 'Refrain']);
    expect(texts(lyrics)[1]).toBe('This is my story this is my song\nPraising my Savior all the day long');
  });

  it('lists a header without words in the sections but gives it no slide', () => {
    const lyrics = parseLyrics(`[Intro]

[Verse 1]
Amazing grace how sweet the sound

[Instrumental]

[Verse 2]
The Lord has promised good to me
`);
    expect(labels(lyrics)).toEqual(['Verse 1', 'Verse 2']);
    expect(lyrics.sections).toEqual(['Intro', 'Verse 1', 'Instrumental', 'Verse 2']);
  });
});

describe('words without headers', () => {
  it('names the stanzas of a file with no header Verse 1, Verse 2, ...', () => {
    const lyrics = parseLyrics(`Amazing grace how sweet the sound
That saved a wretch like me

'Twas grace that taught my heart to fear
And grace my fears relieved

Through many dangers toils and snares
I have already come`);
    expect(labels(lyrics)).toEqual(['Verse 1', 'Verse 2', 'Verse 3']);
    expect(lyrics.sections).toEqual(['Verse 1', 'Verse 2', 'Verse 3']);
    expect(lyrics.cues.map((cue) => cue.index)).toEqual([0, 1, 2]);
  });

  it('keeps words before the first header under an empty label', () => {
    const lyrics = parseLyrics(`Amazing grace how sweet the sound

[Chorus]
This is my story this is my song`);
    expect(labels(lyrics)).toEqual(['', 'Chorus']);
    expect(lyrics.sections).toEqual(['Chorus']);
  });

  it('reads a hymnal that numbers its stanzas', () => {
    const lyrics = parseLyrics(`1 Amazing grace how sweet the sound
That saved a wretch like me

2. 'Twas grace that taught my heart to fear
And grace my fears relieved`);
    expect(labels(lyrics)).toEqual(['Verse 1', 'Verse 2']);
    expect(texts(lyrics)[0]).toBe('Amazing grace how sweet the sound\nThat saved a wretch like me');
  });

  it('drops an opening line that only repeats the title', () => {
    const lyrics = parseLyrics('Blessed Assurance\n\n[Verse 1]\nBlessed assurance Jesus is mine', {
      title: 'Blessed Assurance',
    });
    expect(texts(lyrics)).toEqual(['Blessed assurance Jesus is mine']);
  });

  it('gives an empty result for an empty file', () => {
    expect(parseLyrics('')).toEqual({ cues: [], sections: [] });
    expect(parseLyrics('\n\n   \n')).toEqual({ cues: [], sections: [] });
  });
});

describe('a section written out again', () => {
  const sheet = `[Verse 1]
Blessed assurance Jesus is mine

[Chorus]
This is my story this is my song
Praising my Savior all the day long

[Verse 2]
Perfect submission perfect delight

[Chorus]
This is my story this is my song
Praising my Savior all the day long
`;

  it('adds no slides for the repeat, and records the order the sheet performs', () => {
    const lyrics = parseLyrics(sheet);
    expect(labels(lyrics)).toEqual(['Verse 1', 'Chorus', 'Verse 2']);
    expect(lyrics.sections).toEqual(['Verse 1', 'Chorus', 'Verse 2', 'Chorus']);
  });

  it('takes a bare header as "again" and counts a repeat mark', () => {
    const lyrics = parseLyrics(`[Chorus]
This is my story this is my song

[Verse 1]
Blessed assurance Jesus is mine

[Chorus]

[Bridge] (x2)
Watching and waiting looking above
`);
    expect(labels(lyrics)).toEqual(['Chorus', 'Verse 1', 'Bridge']);
    expect(lyrics.sections).toEqual(['Chorus', 'Verse 1', 'Chorus', 'Bridge', 'Bridge']);
  });

  it('gives a header that comes back with other words the next free number', () => {
    const lyrics = parseLyrics(`[Chorus]
This is my story this is my song

[Chorus]
Praising my Savior all the day long
`);
    expect(labels(lyrics)).toEqual(['Chorus', 'Chorus 2']);
    expect(lyrics.sections).toEqual(['Chorus', 'Chorus 2']);
  });
});

describe('chord charts', () => {
  it('strips inline chords, chord-only lines and ChordPro directives', () => {
    const lyrics = parseLyrics(`{title: Amazing Grace}
{key: G}
# capo 2
[Intro]
| G  | C/G  | G  | D7 |

[Verse 1]
     G              C        G
[G]Amazing [G7]grace how [C]sweet the [G]sound
                      Em    D
That saved a [Em]wretch like [D]me

{soc}
[G]This is my [C]story
{eoc}
`);
    expect(texts(lyrics)).toEqual([
      'Amazing grace how sweet the sound\nThat saved a wretch like me',
      'This is my story',
    ]);
    expect(labels(lyrics)).toEqual(['Verse 1', 'Chorus']);
    expect(lyrics.sections).toEqual(['Intro', 'Verse 1', 'Chorus']);
  });

  it('does not mistake ordinary words for chords', () => {
    const lyrics = parseLyrics('[Verse 1]\nA mighty fortress is our God\nAm I a soldier of the cross');
    expect(texts(lyrics)).toEqual(['A mighty fortress is our God\nAm I a soldier of the cross']);
  });
});

describe('slides', () => {
  const stanza = `[Verse 1]
Amazing grace how sweet the sound
That saved a wretch like me
I once was lost but now am found
Was blind but now I see
'Twas grace that taught my heart to fear`;

  it('keeps a stanza whole unless told to split it', () => {
    expect(parseLyrics(stanza).cues).toHaveLength(1);
    expect(parseLyrics(stanza, { maxLinesPerSlide: 0 }).cues).toHaveLength(1);
    expect(parseLyrics(stanza, { maxLinesPerSlide: 5 }).cues).toHaveLength(1);
  });

  it('splits a long stanza into slides of even length', () => {
    const lyrics = parseLyrics(stanza, { maxLinesPerSlide: 2 });
    expect(texts(lyrics).map((text) => text.split('\n').length)).toEqual([2, 2, 1]);
    expect(labels(lyrics)).toEqual(['Verse 1', 'Verse 1', 'Verse 1']);
    expect(lyrics.cues.map((cue) => cue.index)).toEqual([0, 1, 2]);
    expect(
      texts(parseLyrics(stanza, { maxLinesPerSlide: 3 })).map((text) => text.split('\n').length),
    ).toEqual([3, 2]);
  });

  it('handles Windows line endings and trailing spaces', () => {
    const lyrics = parseLyrics('[Verse 1]\r\nAmazing grace  \r\n\r\n[Verse 2]\r\nThe Lord has promised\r\n');
    expect(texts(lyrics)).toEqual(['Amazing grace', 'The Lord has promised']);
  });
});
