import { describe, expect, it } from 'vitest';
import { detectRepeatCue, PositionTracker, type TrackerBlock } from './tracker.ts';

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

  it('keeps its position for a slide the path does not contain', () => {
    const tracker = new PositionTracker(BLOCKS, ['Verse 1']);
    tracker.anchor(1);
    tracker.anchor(5);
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
    tracker.anchor(5); // the last slide of verse 2; the plan goes back to the chorus
    expect(hearing(tracker, 'He will my shield and portion be as long as life endures')).toMatchObject({
      proposal: { index: 2, label: 'Chorus' },
    });
    tracker.anchor(2);
    tracker.anchor(3); // the last slide of the plan
    expect(hearing(tracker, 'Tis grace has brought me safe thus far and grace will lead me home')).toBeNull();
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

describe('tail', () => {
  it('keeps only the last words heard', () => {
    const tracker = song({ tailTokens: 4 });
    tracker.feed('one two three');
    tracker.feed('four five six');
    expect(tracker.tail).toEqual(['three', 'four', 'five', 'six']);
  });
});
