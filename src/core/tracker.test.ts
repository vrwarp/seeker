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

describe('tail', () => {
  it('keeps only the last words heard', () => {
    const tracker = song({ tailTokens: 4 });
    tracker.feed('one two three');
    tracker.feed('four five six');
    expect(tracker.tail).toEqual(['three', 'four', 'five', 'six']);
  });
});
