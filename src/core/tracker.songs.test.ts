/**
 * Whole hymns sung through the tracker, a word at a time, as the engine runs it when Seeker is changing slides.
 *
 * The other tracker tests each look at one move. These look for what only a whole song shows: a rule that is
 * right for the move it was written for and sends some other song to the wrong slide. The hymns are chosen for
 * their shapes: verses that open with the same line, a refrain whose words end every verse, slides of a few
 * words, slides that repeat a phrase. All are long out of copyright.
 */

import { describe, expect, it } from 'vitest';
import { PositionTracker, type TrackerBlock } from './tracker.ts';

interface Hymn {
  title: string;
  /** Sections in deck order, each with its slides. */
  sections: [label: string, slides: string[]][];
  arrangement: string[];
}

const HYMNS: Hymn[] = [
  {
    title: 'Amazing Grace (Newton, 1779)',
    sections: [
      [
        'Verse 1',
        [
          'Amazing grace how sweet the sound\nThat saved a wretch like me',
          'I once was lost but now am found\nWas blind but now I see',
        ],
      ],
      [
        'Verse 2',
        [
          'Twas grace that taught my heart to fear\nAnd grace my fears relieved',
          'How precious did that grace appear\nThe hour I first believed',
        ],
      ],
      [
        'Verse 3',
        [
          'Through many dangers toils and snares\nI have already come',
          'Tis grace hath brought me safe thus far\nAnd grace will lead me home',
        ],
      ],
      [
        'Verse 4',
        [
          'When we have been there ten thousand years\nBright shining as the sun',
          'We have no less days to sing Gods praise\nThan when we first begun',
        ],
      ],
    ],
    arrangement: ['Verse 1', 'Verse 2', 'Verse 3', 'Verse 4'],
  },
  {
    // The first and last verses open with the same line, and their second slides are the same words throughout.
    title: 'Holy, Holy, Holy (Heber, 1826)',
    sections: [
      [
        'Verse 1',
        [
          'Holy holy holy Lord God Almighty\nEarly in the morning our song shall rise to thee',
          'Holy holy holy merciful and mighty\nGod in three persons blessed Trinity',
        ],
      ],
      [
        'Verse 2',
        [
          'Holy holy holy all the saints adore thee\nCasting down their golden crowns around the glassy sea',
          'Cherubim and seraphim falling down before thee\nWhich wert and art and evermore shalt be',
        ],
      ],
      [
        'Verse 3',
        [
          'Holy holy holy though the darkness hide thee\nThough the eye of sinful man thy glory may not see',
          'Only thou art holy there is none beside thee\nPerfect in power in love and purity',
        ],
      ],
      [
        'Verse 4',
        [
          'Holy holy holy Lord God Almighty\nAll thy works shall praise thy name in earth and sky and sea',
          'Holy holy holy merciful and mighty\nGod in three persons blessed Trinity',
        ],
      ],
    ],
    arrangement: ['Verse 1', 'Verse 2', 'Verse 3', 'Verse 4'],
  },
  {
    // A refrain sung after every verse, made of the words that end the first and last verses.
    title: 'It Is Well with My Soul (Spafford, 1873)',
    sections: [
      [
        'Verse 1',
        [
          'When peace like a river attendeth my way\nWhen sorrows like sea billows roll',
          'Whatever my lot thou hast taught me to say\nIt is well it is well with my soul',
        ],
      ],
      ['Refrain', ['It is well with my soul\nIt is well it is well with my soul']],
      [
        'Verse 2',
        [
          'Though Satan should buffet though trials should come\nLet this blest assurance control',
          'That Christ has regarded my helpless estate\nAnd hath shed his own blood for my soul',
        ],
      ],
      [
        'Verse 3',
        [
          'My sin oh the bliss of this glorious thought\nMy sin not in part but the whole',
          'Is nailed to the cross and I bear it no more\nPraise the Lord praise the Lord O my soul',
        ],
      ],
      [
        'Verse 4',
        [
          'And Lord haste the day when my faith shall be sight\nThe clouds be rolled back as a scroll',
          'The trump shall resound and the Lord shall descend\nEven so it is well with my soul',
        ],
      ],
    ],
    arrangement: ['Verse 1', 'Refrain', 'Verse 2', 'Refrain', 'Verse 3', 'Refrain', 'Verse 4', 'Refrain'],
  },
  {
    // Four slides to a verse.
    title: 'Come, Thou Fount of Every Blessing (Robinson, 1758)',
    sections: [
      [
        'Verse 1',
        [
          'Come thou fount of every blessing\nTune my heart to sing thy grace',
          'Streams of mercy never ceasing\nCall for songs of loudest praise',
          'Teach me some melodious sonnet\nSung by flaming tongues above',
          'Praise the mount I am fixed upon it\nMount of thy redeeming love',
        ],
      ],
      [
        'Verse 2',
        [
          'Here I raise my Ebenezer\nHither by thy help I am come',
          'And I hope by thy good pleasure\nSafely to arrive at home',
          'Jesus sought me when a stranger\nWandering from the fold of God',
          'He to rescue me from danger\nInterposed his precious blood',
        ],
      ],
      [
        'Verse 3',
        [
          'O to grace how great a debtor\nDaily I am constrained to be',
          'Let thy goodness like a fetter\nBind my wandering heart to thee',
          'Prone to wander Lord I feel it\nProne to leave the God I love',
          'Here is my heart O take and seal it\nSeal it for thy courts above',
        ],
      ],
    ],
    arrangement: ['Verse 1', 'Verse 2', 'Verse 3'],
  },
  {
    // Slides of six words, every one opening with the same word.
    title: 'The Doxology (Ken, 1674)',
    sections: [
      [
        'Doxology',
        [
          'Praise God from whom all blessings flow',
          'Praise him all creatures here below',
          'Praise him above ye heavenly host',
          'Praise Father Son and Holy Ghost',
        ],
      ],
    ],
    arrangement: ['Doxology'],
  },
];

interface Sung {
  path: number[];
  /** The slides shown, in order, the one showing at the start included. */
  shown: number[];
  /** How many words were sung while another slide than their own was showing, and how many words in all. */
  wrong: number;
  words: number;
}

/**
 * Sing the hymn through as planned. `lose` is the share of words the transcript drops, chosen by a fixed
 * sequence so that a failure can be run again.
 */
function sing(hymn: Hymn, lose = 0, seed = 1): Sung {
  const blocks: TrackerBlock[] = [];
  for (const [label, slides] of hymn.sections) {
    for (const text of slides) blocks.push({ index: blocks.length, label, text });
  }
  const tracker = new PositionTracker(blocks, hymn.arrangement);
  const path = tracker.path;
  const first = path[0] ?? 0;
  tracker.anchor(first);
  let state = seed;
  const random = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
  const out: Sung = { path, shown: [first], wrong: 0, words: 0 };
  for (const index of path) {
    for (const word of (blocks[index]?.text ?? '').split(/\s+/)) {
      out.words += 1;
      if (tracker.currentIndex !== index) out.wrong += 1;
      if (lose > 0 && random() < lose) continue;
      tracker.feed(word);
      const entered = tracker.propose();
      const proposal =
        entered && entered.confidence >= 0.9 && entered.margin >= 0.08 ? entered : tracker.atSlideEnd();
      if (!proposal) continue;
      out.shown.push(proposal.index);
      tracker.anchor(proposal.index);
    }
  }
  return out;
}

describe.each(HYMNS)('$title, sung through as planned', (hymn) => {
  it('has every slide up before its first word, on a transcript that loses nothing', () => {
    const result = sing(hymn);
    expect(result.shown).toEqual(result.path);
    expect(result.wrong).toBe(0);
  });

  it.each([
    [0.04, 1],
    [0.04, 2],
    [0.04, 3],
    [0.08, 1],
    [0.08, 2],
    [0.08, 3],
  ])(
    'shows every slide in its turn and no other when the transcript loses %f of the words (sequence %i)',
    (lose, seed) => {
      const result = sing(hymn, lose, seed);
      // Never a slide out of turn: a lost word makes a slide late, by the few words it takes to know it.
      expect(result.shown).toEqual(result.path);
      expect(result.wrong / result.words).toBeLessThan(0.2);
    },
  );
});
