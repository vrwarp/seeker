import { describe, expect, it } from 'vitest';
import { detectRepeatCue, expandArrangement, PositionTracker, type TrackerBlock } from './tracker.ts';

// A miniature worship song: two verses and a chorus that repeats.
const BLOCKS: TrackerBlock[] = [
  { index: 0, text: 'Amazing grace how sweet the sound\nthat saved a wretch like me', label: 'Verse 1' },
  { index: 1, text: 'I once was lost but now am found\nwas blind but now I see', label: 'Verse 1' },
  {
    index: 2,
    text: 'Through many dangers toils and snares\nI have already come',
    label: 'Chorus',
  },
  { index: 3, text: 'Tis grace has brought me safe thus far\nand grace will lead me home', label: 'Chorus' },
  { index: 4, text: 'The Lord has promised good to me\nHis word my hope secures', label: 'Verse 2' },
  { index: 5, text: 'He will my shield and portion be\nas long as life endures', label: 'Verse 2' },
];
const ARRANGEMENT = ['Verse 1', 'Chorus', 'Verse 2', 'Chorus'];
const song = (options = {}) => new PositionTracker(BLOCKS, ARRANGEMENT, options);

/**
 * The tracker as the engine runs it when Seeker is changing slides: the transcript arrives a word at a time,
 * the opening words of another slide are the stronger sign, the end of this one calls for the next, and every
 * change asked for is made. Returns each change as [slide index, why, the word it came on].
 */
function sung(tracker: PositionTracker, transcript: string): [number, string, string][] {
  const changes: [number, string, string][] = [];
  for (const word of transcript.split(/\s+/).filter(Boolean)) {
    tracker.feed(` ${word}`);
    const entered = tracker.propose();
    const proposal =
      entered && entered.confidence >= 0.9 && entered.margin >= 0.08 ? entered : tracker.atSlideEnd();
    if (!proposal) continue;
    changes.push([proposal.index, proposal.reason, word]);
    tracker.anchor(proposal.index);
  }
  return changes;
}
const VERSE_1 =
  'Amazing grace how sweet the sound that saved a wretch like me I once was lost but now am found was blind but now I see';
const CHORUS =
  'Through many dangers toils and snares I have already come Tis grace has brought me safe thus far and grace will lead me home';
const VERSE_2 =
  'The Lord has promised good to me His word my hope secures He will my shield and portion be as long as life endures';

describe('path expansion', () => {
  it('expands the arrangement to a slide path', () => {
    expect(song().path).toEqual([0, 1, 2, 3, 4, 5, 2, 3]);
  });

  it('tolerates numbered arrangement entries', () => {
    const tracker = new PositionTracker(BLOCKS, ['1. Verse 1', '2) Chorus', '3. Verse 2', '4. Chorus']);
    expect(tracker.path).toEqual([0, 1, 2, 3, 4, 5, 2, 3]);
  });

  it('gives sections the deck does not have no slides', () => {
    const tracker = new PositionTracker(BLOCKS, ['Intro', 'Verse 1', 'Instrumental', 'Chorus']);
    expect(tracker.path).toEqual([0, 1, 2, 3]);
  });

  it('names every entry of an arrangement, those without slides too', () => {
    expect(expandArrangement(BLOCKS, ['1. Verse 1', 'Turnaround', 'Chorus'])).toEqual([
      { entry: 'Verse 1', indices: [0, 1] },
      { entry: 'Turnaround', indices: [] },
      { entry: 'Chorus', indices: [2, 3] },
    ]);
    expect(expandArrangement(BLOCKS, null)).toEqual([]);
  });

  it('falls back to deck order without an arrangement, or when no entry names a section', () => {
    expect(new PositionTracker(BLOCKS, null).path).toEqual([0, 1, 2, 3, 4, 5]);
    expect(new PositionTracker(BLOCKS, []).path).toEqual([0, 1, 2, 3, 4, 5]);
    expect(new PositionTracker(BLOCKS, ['Intro', 'Outro']).path).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('matches section names whatever their case and punctuation', () => {
    expect(new PositionTracker(BLOCKS, ['VERSE 1', 'chorus:']).path).toEqual([0, 1, 2, 3]);
  });

  it('has no position on an empty deck', () => {
    const tracker = new PositionTracker([], null);
    expect(tracker.currentIndex).toBeNull();
    expect(tracker.nextIndex).toBeNull();
    expect(tracker.nearBoundary()).toBe(false);
    expect(tracker.propose()).toBeNull();
  });
});

describe('proposals', () => {
  it('proposes the next slide when the lyrics enter it', () => {
    const tracker = song();
    tracker.feed('that saved a wretch like me'); // ending of slide 0
    tracker.feed('I once was lost but now am found'); // opening of slide 1
    const proposal = tracker.propose();
    expect(proposal?.index).toBe(1);
    expect(proposal?.reason).toBe('arrangement_next');
    expect(proposal!.confidence).toBeGreaterThanOrEqual(tracker.options.proposeThreshold);
    expect(proposal!.margin).toBeGreaterThan(0);
  });

  it('proposes nothing without evidence', () => {
    const tracker = song();
    tracker.feed('something entirely different is being sung here');
    expect(tracker.propose()).toBeNull();
  });

  it('never proposes paraphrased blocks, however well the words match', () => {
    const sermon = new PositionTracker(
      BLOCKS.map((block) => ({ ...block, verbatim: false })),
      null,
    );
    sermon.feed('I once was lost but now am found');
    expect(sermon.propose()).toBeNull();
    expect(sermon.hypotheses().map((hypothesis) => hypothesis.reason)).toEqual(['current']);
  });

  it('proposes a scripture reading inside a sermon, and only the reading', () => {
    const sermon = new PositionTracker(
      [
        { index: 0, text: 'Welcome and introduction to the theme of light', label: 'intro', verbatim: false },
        { index: 1, text: 'The people walking in darkness have seen a great light', label: 'Isaiah 9:2' },
        { index: 2, text: 'What darkness means for us today', label: 'point 1', verbatim: false },
        { index: 3, text: 'For to us a child is born to us a son is given', label: 'Isaiah 9:6' },
      ],
      null,
    );
    sermon.feed('turn with me to Isaiah nine verse six for to us a child is born to us a son is given');
    const proposal = sermon.propose();
    expect(proposal?.index).toBe(3);
    expect(proposal?.reason).toBe('section_jump');
    expect(sermon.hypotheses().every((hypothesis) => hypothesis.index !== 2)).toBe(true);
  });

  it('proposes the chorus return after verse two', () => {
    const tracker = song();
    for (const index of [1, 2, 3, 4, 5]) tracker.anchor(index);
    tracker.feed('as long as life endures');
    tracker.feed('through many dangers toils and snares');
    expect(tracker.propose()?.index).toBe(2);
  });

  it('waits for fresh words after a slide change', () => {
    const tracker = song({ minEvidenceTokens: 6 });
    tracker.feed('I once was lost but now am found');
    tracker.anchor(1); // the change consumed the evidence
    tracker.feed('through many'); // two words since
    expect(tracker.propose()).toBeNull();
  });
});

describe('anchor', () => {
  it('prefers the upcoming occurrence of a repeated slide', () => {
    const tracker = song();
    for (const index of [1, 2, 3, 4]) tracker.anchor(index);
    // Chorus slide 2 is at path positions 2 and 6; from position 4 the upcoming one must win.
    tracker.anchor(2);
    expect(tracker.currentIndex).toBe(2);
    expect(tracker.nextIndex).toBe(3);
    tracker.anchor(3);
    expect(tracker.nextIndex).toBeNull();
  });

  it('falls back to the nearest occurrence behind', () => {
    const tracker = song();
    for (const index of [1, 2, 3, 4, 5, 2, 3]) tracker.anchor(index);
    tracker.anchor(4); // the operator jumps back to verse 2
    expect(tracker.currentIndex).toBe(4);
    expect(tracker.nextIndex).toBe(5);
  });

  it('knows when the screen is on a slide the arrangement leaves out, and keeps its place in the plan', () => {
    const tracker = new PositionTracker(BLOCKS, ['Verse 1', 'Chorus']);
    tracker.anchor(1);
    tracker.anchor(5); // Verse 2 is in the deck and not in the arrangement
    expect(tracker.currentIndex).toBe(5);
    // There is no plan from a slide nobody planned to show, so nothing is shown ahead of its words there.
    expect(tracker.nextIndex).toBeNull();
    for (const word of 'He will my shield and portion be as long as life endures'.split(' '))
      tracker.feed(word);
    expect(tracker.atSlideEnd()).toBeNull();
    // The words of the plan's next slide bring it back, and the plan goes on from where it was.
    tracker.feed('Through many dangers toils and snares');
    expect(tracker.propose()).toMatchObject({ index: 2, reason: 'section_jump' });
    tracker.anchor(2);
    expect(tracker.currentIndex).toBe(2);
    expect(tracker.nextIndex).toBe(3);
  });

  it('ignores a slide number the deck does not have', () => {
    const tracker = new PositionTracker(BLOCKS, ['Verse 1']);
    tracker.anchor(1);
    tracker.anchor(99);
    expect(tracker.currentIndex).toBe(1);
  });
});

describe('ad-lib repeats: the arrangement is a prior, not a path', () => {
  it('proposes an unplanned chorus repeat after the arrangement ends', () => {
    const tracker = new PositionTracker(BLOCKS, ['Verse 1', 'Chorus']);
    for (const index of [1, 2, 3]) tracker.anchor(index);
    expect(tracker.nextIndex).toBeNull();
    tracker.feed('and grace will lead me home'); // chorus ending
    tracker.feed('through many dangers toils and snares'); // chorus restarts
    const proposal = tracker.propose();
    expect(proposal?.index).toBe(2);
    expect(proposal?.reason).toBe('repeat_section');
  });

  it('follows a tag ending through several repeats', () => {
    const tracker = new PositionTracker(BLOCKS, ['Verse 1', 'Chorus']);
    for (const index of [1, 2, 3]) tracker.anchor(index);
    tracker.feed('through many dangers toils and snares I have already');
    expect(tracker.propose()?.index).toBe(2);
    tracker.anchor(2);
    tracker.feed('tis grace has brought me safe thus far');
    expect(tracker.propose()?.index).toBe(3);
    tracker.anchor(3);
    tracker.feed('through many dangers toils and snares I have already');
    expect(tracker.propose()?.index).toBe(2);
  });

  it('yields to what is sung when the arrangement is wrong', () => {
    const blocks = [
      ...BLOCKS,
      { index: 6, text: 'You break every chain and set the captive free', label: 'Bridge' },
    ];
    const tracker = new PositionTracker(blocks, ['Verse 1', 'Chorus', 'Verse 2']);
    for (const index of [1, 2, 3]) tracker.anchor(index);
    expect(tracker.nextIndex).toBe(4); // the (wrong) plan says verse 2
    tracker.feed('you break every chain and set the captive free');
    const proposal = tracker.propose();
    expect(proposal?.index).toBe(6);
    expect(proposal?.reason).toBe('section_jump');
  });

  it('lets the plan separate twin sections, and refuses to guess once it cannot', () => {
    const tracker = new PositionTracker(
      [
        { index: 0, text: 'Verse words that are unique here', label: 'Verse 1' },
        { index: 1, text: 'Sing it out sing it loud forever', label: 'Chorus 1' },
        { index: 2, text: 'Sing it out sing it loud forever', label: 'Chorus 2' },
      ],
      ['Verse 1', 'Chorus 1', 'Chorus 2'],
    );
    // From the verse, chorus 1 is the planned next slide and chorus 2 a jump: the prior separates them.
    tracker.feed('sing it out sing it loud forever');
    expect(tracker.propose()?.index).toBe(1);
    // On chorus 2 with the arrangement exhausted, the twins tie and the tracker holds.
    tracker.anchor(1);
    tracker.anchor(2);
    tracker.feed('sing it out sing it loud forever');
    expect(tracker.propose()).toBeNull();
    const movers = tracker.hypotheses().filter((hypothesis) => hypothesis.reason !== 'current');
    expect(movers[0]!.evidence).toBeGreaterThanOrEqual(tracker.options.proposeThreshold);
  });

  it('exposes its scored candidates', () => {
    const tracker = song();
    tracker.feed('through many dangers toils and snares');
    const hypotheses = tracker.hypotheses();
    expect(hypotheses[0]!.index).toBe(2);
    expect(hypotheses[0]!.evidence).toBeGreaterThan(0.9);
    const reasons = new Set(hypotheses.map((hypothesis) => hypothesis.reason));
    expect(reasons.has('current')).toBe(true);
    expect(reasons.has('section_jump')).toBe(true);
    for (const hypothesis of hypotheses) {
      expect(hypothesis.score).toBeCloseTo(hypothesis.evidence * hypothesis.prior, 12);
    }
  });

  it('knows section labels', () => {
    expect(song().labelFor(2)).toBe('Chorus');
    expect(song().labelFor(99)).toBe('');
  });
});

describe('repeat cues', () => {
  it('detects what leaders say before a repeat', () => {
    expect(detectRepeatCue('ONE more time, church!')).toBe('one more time');
    expect(detectRepeatCue("let's sing it again")).toBe("let's sing it again");
    expect(detectRepeatCue('let’s sing that again')).toBe("let's sing that again");
    expect(detectRepeatCue('this is the last time')).toBe('last time');
  });

  it('ignores ordinary lyrics', () => {
    expect(detectRepeatCue('I am born again in Your love')).toBeNull();
    expect(detectRepeatCue('through many dangers')).toBeNull();
  });
});

describe('boundary', () => {
  it('is near when the ending of the current block has been heard', () => {
    const tracker = song();
    tracker.feed('that saved a wretch like me');
    expect(tracker.nearBoundary()).toBe(true);
  });

  it('is not near on unrelated words', () => {
    const tracker = song();
    tracker.feed('the pastor is welcoming everyone to the service');
    expect(tracker.nearBoundary()).toBe(false);
  });

  it('tolerates transcription noise', () => {
    const tracker = song();
    tracker.feed('saved a rich like me'); // "wretch" misheard, "that" dropped
    expect(tracker.nearBoundary()).toBe(true);
  });
});

describe('the end of a slide', () => {
  /** Feed words one at a time, as the real API sends them, and report the first proposal and the word it came on. */
  const hearing = (tracker: PositionTracker, words: string) => {
    for (const word of words.split(' ')) {
      tracker.feed(` ${word}`);
      const proposal = tracker.atSlideEnd();
      if (proposal) return { proposal, on: word };
    }
    return null;
  };

  it('calls for the planned next slide on the last word of the one on screen', () => {
    const tracker = song();
    const heard = hearing(
      tracker,
      'Amazing grace how sweet the sound that saved a wretch like me I once was lost',
    );
    expect(heard).toMatchObject({
      on: 'me',
      proposal: { index: 1, reason: 'slide_end', label: 'Verse 1' },
    });
    expect(heard!.proposal.confidence).toBeGreaterThanOrEqual(0.9);
    // Words of the next slide are not needed, and `propose()` has nothing to say yet.
    expect(tracker.propose()).toBeNull();
  });

  it('does not end a slide on its last words alone: most of it must have been heard since it came up', () => {
    // The singers come in late, or the words are an echo of something else: only the ending is heard.
    expect(hearing(song(), 'wretch like me')).toBeNull();
    expect(hearing(song(), 'saved a wretch like me')).toBeNull();
    expect(hearing(song(), 'sound that saved a wretch like me')).toBeNull();
    // Eight of its twelve words, the last ones among them: it has ended.
    expect(hearing(song(), 'the sound that saved a wretch like me')?.on).toBe('me');
  });

  it('counts from the moment the slide came up', () => {
    const tracker = song();
    tracker.feed('Amazing grace how sweet the sound that saved a wretch like me');
    tracker.anchor(1); // the slide changed: what was heard before belongs to the slide before
    expect(tracker.atSlideEnd()).toBeNull();
    expect(hearing(tracker, 'I once was lost but now am found was blind but now I see')).toMatchObject({
      on: 'see',
      proposal: { index: 2, label: 'Chorus' },
    });
  });

  it('survives a word the transcript got wrong or dropped', () => {
    const tracker = song();
    expect(
      hearing(tracker, 'amazing grace how sweet the sound that saved a wrench like me')?.proposal.index,
    ).toBe(1);
    const dropped = song();
    expect(hearing(dropped, 'amazing grace how sweet the sound saved a wretch like me')?.proposal.index).toBe(
      1,
    );
  });

  it('wants the whole slide when its closing words also occur earlier in it', () => {
    const blocks: TrackerBlock[] = [
      { index: 0, label: 'Chorus', text: 'Holy holy holy Lord God Almighty\nholy holy holy' },
      { index: 1, label: 'Verse', text: 'Early in the morning our song shall rise to thee' },
    ];
    const tracker = new PositionTracker(blocks, null);
    // "holy holy holy" is how the slide ends, and also how it begins.
    expect(hearing(tracker, 'holy holy holy')).toBeNull();
    expect(hearing(tracker, 'Lord God Almighty holy holy')).toBeNull();
    expect(hearing(tracker, 'holy')).toMatchObject({ proposal: { index: 1 } });
  });

  it('follows the arrangement into a repeat, and has nothing to call for at the end of the plan', () => {
    const tracker = song();
    tracker.anchor(5); // joined on the last slide of verse 2; the plan goes back to the chorus from there
    expect(hearing(tracker, 'He will my shield and portion be as long as life endures')).toMatchObject({
      proposal: { index: 2, label: 'Chorus' },
    });
    const last = song();
    last.anchor(3);
    last.anchor(4);
    last.anchor(5);
    last.anchor(2);
    last.anchor(3); // the chorus the second time round: the last slide of the plan
    expect(last.nextIndex).toBeNull();
    expect(hearing(last, 'Tis grace has brought me safe thus far and grace will lead me home')).toBeNull();
  });

  it('leaves paraphrased slides alone, on either side', () => {
    const blocks: TrackerBlock[] = [
      { index: 0, label: 'Reading', text: 'The people walking in darkness have seen a great light' },
      { index: 1, label: 'Point', text: 'Light shows you what is really in the room', verbatim: false },
      {
        index: 2,
        label: 'Reading',
        text: 'The light shines in the darkness and the darkness has not overcome it',
      },
    ];
    const tracker = new PositionTracker(blocks, null);
    // A reading ends, but what follows is said in the speaker's own words: no telling when.
    expect(hearing(tracker, 'the people walking in darkness have seen a great light')).toBeNull();
    tracker.anchor(1);
    expect(hearing(tracker, 'light shows you what is really in the room')).toBeNull();
  });

  it('replays the first real run: each slide is called for before its line begins', () => {
    // The room transcript exactly as the real API delivered it on 2026-12-24, with the second each committed
    // fragment arrived at. The reader's lines began at 1.0, 7.9, 14.9 and 21.5 seconds.
    const heard: [number, string][] = [
      [2.2, ' Amazing'],
      [2.8, ' grace'],
      [3.0, ' how'],
      [3.4, ' sweet'],
      [3.6, ' the'],
      [4.2, ' sound'],
      [4.4, ' that'],
      [4.8, ' saved a'],
      [5.2, ' wretch'],
      [5.4, ' like'],
      [5.6, ' me'],
      [8.8, ' I'],
      [9.2, ' once was'],
      [9.8, ' lost'],
      [10.0, ' but'],
      [10.2, ' now'],
      [10.4, ' am'],
      [11.0, ' found'],
      [11.2, ' was'],
      [11.6, ' blind'],
      [12.0, ' but'],
      [12.2, ' now'],
      [12.4, ' I'],
      [12.6, ' see'],
      [16.0, ' Twas'],
      [16.4, ' grace'],
      [16.6, ' that'],
      [16.8, ' taught'],
      [17.0, ' my'],
      [17.2, ' heart'],
      [17.4, ' to'],
      [17.8, ' fear'],
      [18.0, ' and'],
      [18.4, ' grace'],
      [18.6, ' my'],
      [18.8, ' fears'],
      [19.4, ' relieved'],
      [22.4, ' How'],
      [22.8, ' precious'],
      [23.0, ' did'],
      [23.2, ' that'],
      [23.6, ' grace'],
      [24.0, ' appear'],
      [24.2, ' the'],
      [24.6, ' hour I'],
      [25.2, ' first'],
      [25.8, ' believed'],
    ];
    const lineBegins = [1.0, 7.935, 14.885, 21.52];
    const blocks: TrackerBlock[] = [
      { index: 0, label: 'Verse 1', text: 'Amazing grace how sweet the sound\nthat saved a wretch like me' },
      { index: 1, label: 'Verse 1', text: 'I once was lost but now am found\nwas blind but now I see' },
      {
        index: 2,
        label: 'Verse 2',
        text: 'Twas grace that taught my heart to fear\nand grace my fears relieved',
      },
      { index: 3, label: 'Verse 2', text: 'How precious did that grace appear\nthe hour I first believed' },
    ];
    const run = (advanceAtSlideEnd: boolean): [number, number][] => {
      const tracker = new PositionTracker(blocks, ['Verse 1', 'Verse 2']);
      tracker.anchor(0);
      const shown: [number, number][] = [];
      for (const [at, text] of heard) {
        tracker.feed(text);
        const entered = tracker.propose();
        const proposal =
          entered && entered.confidence >= 0.9 && entered.margin >= 0.08
            ? entered
            : advanceAtSlideEnd
              ? tracker.atSlideEnd()
              : null;
        if (!proposal) continue;
        shown.push([proposal.index, at]);
        tracker.anchor(proposal.index);
      }
      return shown;
    };

    // Waiting for the next slide's opening words: each slide about 1.9 seconds after its line began.
    expect(run(false)).toEqual([
      [1, 9.8],
      [2, 16.8],
      [3, 23.2],
    ]);
    // On the last word of the slide before: each slide more than two seconds before its line begins.
    const early = run(true);
    expect(early).toEqual([
      [1, 5.6],
      [2, 12.6],
      [3, 19.4],
    ]);
    for (const [index, at] of early) expect(lineBegins[index]! - at).toBeGreaterThan(2);
  });
});

describe('a slide that came up late, by its opening words', () => {
  // The Doxology (Ken, 1674): four short slides.
  const doxology: TrackerBlock[] = [
    { index: 0, label: 'Doxology', text: 'Praise God from whom all blessings flow' },
    { index: 1, label: 'Doxology', text: 'Praise him all creatures here below' },
    { index: 2, label: 'Doxology', text: 'Praise him above ye heavenly host' },
    { index: 3, label: 'Doxology', text: 'Praise Father Son and Holy Ghost' },
  ];

  it('is still heard out, so the slides after it are not late too', () => {
    const tracker = new PositionTracker(doxology, null);
    tracker.anchor(0);
    // The transcript loses the last word of the first slide, so its end is not heard.
    const changes = sung(
      tracker,
      'Praise God from whom all blessings Praise him all creatures here below Praise him above ye heavenly host',
    );
    expect(changes).toEqual([
      // Four words in, by its own words.
      [1, 'arrangement_next', 'creatures'],
      // Two words later it ends. The four that brought it up count as heard: six of its six.
      [2, 'slide_end', 'below'],
      [3, 'slide_end', 'host'],
    ]);
  });
});

describe('slides that open with the same line', () => {
  // Holy, Holy, Holy (Heber, 1826). The first and last verses open with the same line, and so do their second
  // slides, which are the same words throughout.
  const hymn: TrackerBlock[] = [
    {
      index: 0,
      label: 'Verse 1',
      text: 'Holy holy holy Lord God Almighty\nEarly in the morning our song shall rise to thee',
    },
    {
      index: 1,
      label: 'Verse 1',
      text: 'Holy holy holy merciful and mighty\nGod in three persons blessed Trinity',
    },
    {
      index: 2,
      label: 'Verse 2',
      text: 'Holy holy holy all the saints adore thee\nCasting down their golden crowns around the glassy sea',
    },
    {
      index: 3,
      label: 'Verse 2',
      text: 'Cherubim and seraphim falling down before thee\nWhich wert and art and evermore shalt be',
    },
    {
      index: 4,
      label: 'Verse 4',
      text: 'Holy holy holy Lord God Almighty\nAll thy works shall praise thy name in earth and sky and sea',
    },
    {
      index: 5,
      label: 'Verse 4',
      text: 'Holy holy holy merciful and mighty\nGod in three persons blessed Trinity',
    },
  ];
  const everyWord = hymn.map((block) => block.text.replace(/\n/g, ' ')).join(' ');

  it('are each shown in their turn, and the one just shown is not left for its twin', () => {
    const tracker = new PositionTracker(hymn, ['Verse 1', 'Verse 2', 'Verse 4']);
    tracker.anchor(0);
    // A slide that has just come up has the slide before it in most of the last words heard. Judged on those,
    // it lost to the other slide with the same opening line: to the last verse during the first, and to the
    // first during the last, with the wrong words on screen from the second line on.
    expect(sung(tracker, everyWord)).toEqual([
      [1, 'slide_end', 'thee'],
      [2, 'slide_end', 'Trinity'],
      [3, 'slide_end', 'sea'],
      [4, 'slide_end', 'be'],
      [5, 'slide_end', 'sea'],
    ]);
    expect(tracker.onPlan).toBe(true);
  });

  it('are still told apart by the plan when the words alone cannot', () => {
    // On the last slide of verse 2 with nothing shown ahead: the opening line belongs to two slides, and the
    // one the plan has next is taken.
    const tracker = new PositionTracker(hymn, ['Verse 1', 'Verse 2', 'Verse 4'], { endThreshold: 2 });
    for (const index of [0, 1, 2, 3]) tracker.anchor(index);
    tracker.feed('Cherubim and seraphim falling down before thee Which wert and art and evermore shalt be');
    tracker.feed('Holy holy holy Lord God');
    expect(tracker.propose()).toMatchObject({ index: 4, reason: 'arrangement_next' });
  });
});

describe('copies of a slide', () => {
  const slides = (texts: readonly [string, string][]): TrackerBlock[] =>
    texts.map(([label, text], index) => ({ index, label, text }));

  it('do not hold each other back: the one the plan comes to next is shown', () => {
    const deck = slides([
      ['Verse 1', 'Lanterns over the harbour wall tonight'],
      ['Refrain 1', 'Carry the river home to the sea'],
      ['Verse 2', 'Sparrows under the chapel roof at dawn'],
      ['Refrain 2', 'Carry the river home to the sea'],
      ['Refrain 3', 'Carry the river home to the sea'],
    ]);
    const tracker = new PositionTracker(deck, ['Verse 1', 'Verse 2', 'Refrain 2', 'Refrain 3']);
    tracker.anchor(0);
    // The plan has verse 2 next, and the refrain is sung instead. Three slides have its words.
    tracker.feed('carry the river home to the sea');
    expect(tracker.propose()).toMatchObject({ index: 3 });
  });

  it('are no reason to leave the one on screen', () => {
    const deck = slides([
      ['Refrain 1', 'Carry the river home to the sea'],
      ['Refrain 2', 'Carry the river home to the sea'],
    ]);
    const tracker = new PositionTracker(deck, null);
    tracker.anchor(0);
    tracker.feed('carry the river home to the sea carry the river');
    expect(tracker.propose()).toBeNull();
  });

  it('are each sung in full before the next comes up', () => {
    const deck = slides([
      ['Tag', 'Ever onward\nEver onward'],
      ['Tag', 'Ever onward\nEver onward'],
      ['Tag', 'Ever onward\nEver onward'],
      ['End', 'Lanterns over the harbour wall tonight'],
    ]);
    const tracker = new PositionTracker(deck, ['Tag', 'End']);
    tracker.anchor(0);
    const heard: [number, number][] = [];
    for (let word = 1; word <= 12; word += 1) {
      tracker.feed(word % 2 ? 'ever' : 'onward');
      const next = tracker.atSlideEnd();
      if (!next) continue;
      heard.push([word, next.index]);
      tracker.anchor(next.index);
    }
    // Four words each. The words of the copy before are not counted again.
    expect(heard).toEqual([
      [4, 1],
      [8, 2],
      [12, 3],
    ]);
  });

  it('with a word or two changed are told apart by the plan', () => {
    const deck = slides([
      ['Bridge 1', 'When morning calls the sleeping valley then the valley will rise and sing'],
      ['Verse', 'Lanterns over the harbour wall tonight'],
      ['Bridge 2', 'When evening calls the sleeping valley then the valley will rise and sing'],
    ]);
    const tracker = new PositionTracker(deck, ['Bridge 1', 'Verse', 'Bridge 2']);
    tracker.anchor(0);
    tracker.anchor(1);
    // Heard as the first of them, with the second planned: a word that was misheard is likelier than a leap.
    tracker.feed('when morning calls the sleeping valley');
    expect(tracker.propose()).toMatchObject({ index: 2 });
  });
});

describe('a chorus the plan did not call for', () => {
  // Slides: 0 and 1 are verse 1, 2 and 3 the chorus, 4 and 5 verse 2. The plan: verse 1, chorus, verse 2, chorus.
  it('is followed, and costs two late slides: the repeat itself and the section after it', () => {
    const tracker = song();
    tracker.anchor(0);
    const changes = sung(tracker, `${VERSE_1} ${CHORUS} ${CHORUS} ${VERSE_2} ${CHORUS}`);
    expect(changes).toEqual([
      [1, 'slide_end', 'me'],
      [2, 'slide_end', 'see'],
      [3, 'slide_end', 'come'],
      // The chorus ends and verse 2 is shown, as planned. The leader takes the chorus again.
      [4, 'slide_end', 'home'],
      // Late by its four opening words. It is taken as the chorus just sung, again: the plan still has verse 2
      // after it. But the plan was wrong a moment ago and is not believed.
      [2, 'section_jump', 'toils'],
      // The rest of the chorus is shown ahead all the same: a section is sung through.
      [3, 'slide_end', 'come'],
      // Not verse 2 ahead of its words: that is another section. Late by its four opening words. They are
      // what the plan said, so the plan is believed again,
      [4, 'arrangement_next', 'promised'],
      [5, 'slide_end', 'secures'],
      // and the last chorus is shown as verse 2 ends.
      [2, 'slide_end', 'endures'],
      [3, 'slide_end', 'come'],
    ]);
    expect(tracker.onPlan).toBe(true);
  });

  it('shows nothing it should not when it was a leap to the last chorus and the song ends there', () => {
    const tracker = song();
    tracker.anchor(0);
    const changes = sung(tracker, `${VERSE_1} ${CHORUS} ${CHORUS}`);
    // The same slides as a repeat, as far as it goes.
    expect(changes.slice(4)).toEqual([
      [2, 'section_jump', 'toils'],
      [3, 'slide_end', 'come'],
    ]);
    // Then the song is over. Verse 2 is what the plan has next, and it is not shown: the plan is not believed.
    expect(tracker.currentIndex).toBe(3);
    expect(tracker.atSlideEnd()).toBeNull();
  });

  it('is the chorus just sung even when the screen has not gone ahead of it', () => {
    const tracker = song();
    for (const index of [0, 1, 2, 3]) tracker.anchor(index);
    // A person goes back to the first slide of the chorus while its last slide is up.
    tracker.anchor(2);
    tracker.anchor(3);
    expect(tracker.nextIndex).toBe(4);
  });
});

describe('believing the plan again', () => {
  it('takes a step into another section that the plan called for and the words bear out', () => {
    const tracker = song();
    for (const index of [0, 1]) tracker.anchor(index);
    // A person goes to verse 2 from verse 1: the plan said the chorus.
    tracker.anchor(4);
    expect(tracker.onPlan).toBe(false);
    // Verse 2 is sung through, its second slide shown ahead: that proves nothing about what comes after.
    expect(sung(tracker, VERSE_2)).toEqual([[5, 'slide_end', 'secures']]);
    expect(tracker.onPlan).toBe(false);
    expect(tracker.atSlideEnd()).toBeNull();
    // The chorus follows, by its words, as the plan has it after verse 2.
    expect(sung(tracker, 'Through many dangers toils')).toEqual([[2, 'arrangement_next', 'toils']]);
    expect(tracker.onPlan).toBe(true);
  });

  it('does not take a person going to the planned slide early as proof, until its words come', () => {
    const tracker = song();
    for (const index of [0, 1]) tracker.anchor(index);
    tracker.anchor(4); // off the plan
    sung(tracker, VERSE_2);
    // A person goes on to the chorus, which the plan has next, before a word of it.
    tracker.anchor(2);
    expect(tracker.onPlan).toBe(false);
    sung(tracker, 'Through many dangers toils');
    expect(tracker.onPlan).toBe(true);
  });

  it('is not proved by a slide that was stepped past without being sung', () => {
    const tracker = song();
    for (const index of [0, 1]) tracker.anchor(index);
    tracker.anchor(4); // off the plan
    // A person steps on through verse 2 to the chorus with nobody singing. The steps are the plan's own, and
    // show nothing about where the singing is.
    tracker.anchor(5);
    tracker.anchor(2);
    sung(tracker, 'Through many dangers toils');
    expect(tracker.onPlan).toBe(false);
  });
});

describe('what the real model sent on 2026-12-25', () => {
  const blocks: TrackerBlock[] = [
    { index: 0, label: 'Verse 1', text: 'Amazing grace how sweet the sound\nthat saved a wretch like me' },
    { index: 1, label: 'Verse 1', text: 'I once was lost but now am found\nwas blind but now I see' },
    {
      index: 2,
      label: 'Verse 2',
      text: 'Twas grace that taught my heart to fear\nand grace my fears relieved',
    },
    { index: 3, label: 'Verse 2', text: 'How precious did that grace appear\nthe hour I first believed' },
  ];
  /** Word by word, as the engine runs the tracker when Seeker is changing slides. Returns each change made. */
  const follow = (transcript: string): [number, string, string][] => {
    const tracker = new PositionTracker(blocks, ['Verse 1', 'Verse 2']);
    tracker.anchor(0);
    const changes: [number, string, string][] = [];
    for (const word of transcript.split(' ')) {
      tracker.feed(` ${word}`);
      const entered = tracker.propose();
      const proposal =
        entered && entered.confidence >= 0.9 && entered.margin >= 0.08 ? entered : tracker.atSlideEnd();
      if (!proposal) continue;
      changes.push([proposal.index + 1, proposal.reason, word]);
      tracker.anchor(proposal.index);
    }
    return changes;
  };

  it('ends a slide although the transcript lost a word near its end', () => {
    // A reading without pauses: "wretch" never arrived, and "am" came as "I'm".
    const changes = follow(
      "Amazing grace how sweet the sound that saved a like me I once was lost but now I'm found was blind " +
        'but now I see Twas grace that taught my heart to fear and grace my fears relieved How precious did ' +
        'that grace appear the hour I first believed',
    );
    // Each slide on the last word of the one before, the first included. Before this was allowed for, the
    // first came four words into its own line instead.
    expect(changes).toEqual([
      [2, 'slide_end', 'me'],
      [3, 'slide_end', 'see'],
      [4, 'slide_end', 'relieved'],
    ]);
  });

  it('follows a reading that leaves the plan and comes back, by its words', () => {
    // The same four lines read in the order 1, 3, 2, 4, as the transcript gave them: it follows the voice.
    const changes = follow(
      'Amazing grace how sweet the sound that saved a wretch like me Twas grace that taught my heart to fear ' +
        'and grace my fears relieved I once was lost but now am found was blind but now I see How precious ' +
        'did that grace appear the hour I first believed',
    );
    expect(changes).toEqual([
      // By the plan, slide 2 follows slide 1, and it is shown as slide 1 ends. This time the plan was wrong.
      [2, 'slide_end', 'me'],
      // Four words of slide 3 say so. Slide 2 was shown and never sung, so the plan is no longer believed.
      [3, 'arrangement_next', 'taught'],
      // Slide 4 is the rest of the section being read, and a section is sung through: shown as slide 3 ends.
      // No song goes from the middle of one verse to the middle of another, but this reading does.
      [4, 'slide_end', 'relieved'],
      // Slide 2 is the middle of a section: nowhere a leader usually goes, but the words are its words. It
      // takes a few more of them than a planned move.
      [2, 'slide_jump', 'but'],
      // What follows slide 2 is another section, and the plan is not believed: nothing is shown ahead. The
      // words bring slide 4.
      [4, 'slide_jump', 'grace'],
    ]);
  });

  it('goes on showing the rest of a section ahead when the plan has failed, and nothing beyond it', () => {
    const tracker = new PositionTracker(blocks, ['Verse 1', 'Verse 2']);
    tracker.anchor(0);
    expect(tracker.onPlan).toBe(true);
    // A person goes to slide 3 from slide 1: the plan said slide 2.
    tracker.anchor(2);
    expect(tracker.onPlan).toBe(false);
    for (const word of 'Twas grace that taught my heart to fear and grace my fears relieved'.split(' ')) {
      tracker.feed(word);
    }
    // Slide 4 is the rest of the verse they went to.
    expect(tracker.atSlideEnd()).toMatchObject({ index: 3, reason: 'slide_end' });
    expect(tracker.onPlan).toBe(false);
  });

  it('does not take the slide it starts on for a departure from the plan', () => {
    const tracker = new PositionTracker(blocks, ['Verse 1', 'Verse 2']);
    // Seeker joins with slide 3 already on screen.
    tracker.anchor(2);
    expect(tracker.onPlan).toBe(true);
    for (const word of 'Twas grace that taught my heart to fear and grace my fears relieved'.split(' ')) {
      tracker.feed(word);
    }
    expect(tracker.atSlideEnd()).toMatchObject({ index: 3, reason: 'slide_end' });
  });

  it('keeps to the plan between twins: a slide in the middle of a section does not outbid the planned next', () => {
    // Two slides open with the same words. The plan says which comes now; without it, nobody can.
    const twins: TrackerBlock[] = [
      { index: 0, label: 'Verse', text: 'When peace like a river attendeth my way' },
      { index: 1, label: 'Refrain', text: 'It is well with my soul it is well it is well' },
      { index: 2, label: 'Verse', text: 'Though Satan should buffet though trials should come' },
      { index: 3, label: 'Refrain 2', text: 'It is well with my soul it is well with my soul' },
    ];
    const tracker = new PositionTracker(twins, null);
    tracker.anchor(0);
    for (const word of 'it is well with my soul'.split(' ')) tracker.feed(word);
    expect(tracker.propose()).toMatchObject({ index: 1, reason: 'arrangement_next' });
  });
});

describe('jumps to the middle of a section', () => {
  it('asks for five of the opening words, where a planned move asks for four', () => {
    // From the chorus, the second slide of verse 1 is nowhere the plan goes and no section's start.
    const jump = song();
    for (const index of [0, 1, 2]) jump.anchor(index);
    jump.feed('I once was lost');
    expect(jump.propose()).toBeNull();
    jump.feed('but');
    jump.feed('now');
    expect(jump.propose()).toMatchObject({ index: 1, reason: 'slide_jump' });

    // The same words reach it in four when it is where the plan goes next.
    const planned = song();
    planned.anchor(0);
    planned.feed('I once was lost');
    expect(planned.propose()).toMatchObject({ index: 1, reason: 'arrangement_next' });
  });

  it('leaves the screen alone when the slide on it explains the words as well', () => {
    // A line of the slide on screen that also opens a slide in the middle of another section.
    const blocks: TrackerBlock[] = [
      { index: 0, label: 'Verse', text: 'Be thou my vision O Lord of my heart' },
      { index: 1, label: 'Verse', text: 'Naught be all else to me save that thou art' },
      {
        index: 2,
        label: 'Refrain',
        text: 'High King of heaven my victory won\nNaught be all else to me save that thou art',
      },
    ];
    const tracker = new PositionTracker(blocks, null);
    tracker.anchor(2);
    for (const word of 'High King of heaven my victory won Naught be all else to me save'.split(' ')) {
      tracker.feed(word);
      expect(tracker.propose()).toBeNull();
    }
  });
});

describe('words heard before the screen last changed', () => {
  it('do not argue for going back to a slide a person moved on from early', () => {
    const tracker = song();
    tracker.anchor(0);
    tracker.feed('Amazing grace how sweet the sound');
    // A person at the desk goes to the next slide while the last line of this one is still to come.
    tracker.anchor(1);
    for (const word of 'that saved a wretch like me'.split(' ')) {
      tracker.feed(word);
      // The last twelve words heard are the whole of slide 1. That is the slide ending, not being entered.
      expect(tracker.propose()).toBeNull();
    }
    // The plan is being followed, a step ahead: the slide they chose is sung next and the one after is shown.
    for (const word of 'I once was lost but now am found was blind but now I see'.split(' '))
      tracker.feed(word);
    expect(tracker.onPlan).toBe(true);
    expect(tracker.atSlideEnd()).toMatchObject({ index: 2 });
  });

  it('do not hide a slide that is sung again from its start', () => {
    const tracker = song();
    tracker.anchor(0);
    tracker.feed('Amazing grace how sweet the sound that saved a wretch like me');
    tracker.anchor(1);
    tracker.feed('Amazing grace how sweet');
    expect(tracker.propose()).toMatchObject({ index: 0, reason: 'repeat_section' });
  });
});

describe('a slide shown ahead of its words', () => {
  const sing = (tracker: PositionTracker, words: string) => {
    for (const word of words.split(' ')) tracker.feed(word);
  };

  it('is not followed by another until it has been heard', () => {
    const tracker = song();
    tracker.anchor(0);
    sing(tracker, 'Amazing grace how sweet the sound that saved a wretch like me');
    expect(tracker.atSlideEnd()).toMatchObject({ index: 1, reason: 'slide_end' });
    tracker.anchor(1);
    // Something else is sung, which happens to close with the last words of the slide now on screen.
    sing(tracker, 'oh how he loves us so yes he loves but now I see');
    expect(tracker.atSlideEnd()).toBeNull();
  });

  it('is followed by the next once its own words are heard', () => {
    const tracker = song();
    tracker.anchor(0);
    sing(tracker, 'Amazing grace how sweet the sound that saved a wretch like me');
    tracker.anchor(1);
    sing(tracker, 'I once was lost but now am found was blind but now I see');
    expect(tracker.atSlideEnd()).toMatchObject({ index: 2, reason: 'slide_end' });
    expect(tracker.onPlan).toBe(true);
  });

  it('counts against the plan when it is left without having been sung', () => {
    const tracker = song();
    tracker.anchor(0);
    sing(tracker, 'Amazing grace how sweet the sound that saved a wretch like me');
    tracker.anchor(1);
    // The singing goes on to the chorus instead: the plan's next step from the slide that was never sung.
    sing(tracker, 'Through many dangers toils and');
    expect(tracker.propose()).toMatchObject({ index: 2 });
    tracker.anchor(2);
    expect(tracker.onPlan).toBe(false);
    // The rest of the chorus is still shown ahead,
    sing(tracker, 'snares I have already come');
    expect(tracker.atSlideEnd()).toMatchObject({ index: 3 });
    tracker.anchor(3);
    // but not the verse the plan has after it.
    sing(tracker, 'Tis grace has brought me safe thus far and grace will lead me home');
    expect(tracker.atSlideEnd()).toBeNull();
  });

  it('does not count a slide with no words to recognise as never sung', () => {
    const blocks: TrackerBlock[] = [
      { index: 0, label: 'Verse', text: 'Amazing grace how sweet the sound that saved a wretch like me' },
      { index: 1, label: 'Turn', text: '' },
      { index: 2, label: 'Reading', text: 'A reading the speaker gives in their own words', verbatim: false },
      { index: 3, label: 'Verse 2', text: 'I once was lost but now am found was blind but now I see' },
      {
        index: 4,
        label: 'Verse 2',
        text: 'Twas grace that taught my heart to fear and grace my fears relieved',
      },
    ];
    const tracker = new PositionTracker(blocks, null);
    for (const index of [0, 1, 2, 3]) tracker.anchor(index);
    expect(tracker.onPlan).toBe(true);
    sing(tracker, 'I once was lost but now am found was blind but now I see');
    expect(tracker.atSlideEnd()).toMatchObject({ index: 4 });
  });
});

describe('tail', () => {
  it('keeps only the last words heard', () => {
    const tracker = song({ tailTokens: 4 });
    tracker.feed('one two three');
    tracker.feed('four five six');
    expect(tracker.tail).toEqual(['three', 'four', 'five', 'six']);
  });
});
