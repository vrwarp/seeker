# Following the slides of somebody who speaks

Experiments of December 2026: can a small language model move the slides of the announcements by listening? It gets the
pictures of the deck and what was said so far, every two seconds, and names the slide that should be up. Part of Seeker as
[`brain.announcements`](../../../README.md#the-announcements-slides), **off unless you turn it on, and never used in a real
service**.

## Results

The measure is the share of the time on the same slide as the reference, with 10 seconds of lateness allowed. The mark to
pass, 85 %, was set before each test.

|                                                  | With 10 s allowed | With none | Ahead of the reference |
| ------------------------------------------------ | ----------------: | --------: | ---------------------: |
| 18 made-up talks                                 |            92.8 % |    ~ 65 % |                    4 % |
| 19 real talks of 2021 (156 minutes)              |            93.2 % |    83.4 % |                  4.7 % |
| 26 other real talks, two unused slides in each   |            95.0 % |    80.6 % |                  1.6 % |
| The same 26, **through Seeker's own code**       |            94.8 % |    79.9 % |                  1.6 % |

In the real talks the reference is the person who ran the slides. In the 19 talks half of the changes came within 4.6 s of
theirs, nine of ten within 9.9 s. The model went back a slide 14 times, the person twice. All 19 talks together cost $0.43, about two cents each,
and no prompt was longer than 10,000 tokens.

The last row is Seeker's follower with the real model, its words coming in at the pace they were spoken. All 5,056 questions
were answered, half of them within 0.7 s, nine of ten within 0.9 s, the slowest in 3 s; together they cost $0.47. Single talks
were between 80 % and 100 % right, and up to 6 points better or worse than in the experiment. Given the experiment's recorded
answers, Seeker sends the same text in every question and makes the same changes, so the rest is the model answering
differently from one time to the next.

Mistakes seen: the next slide during a general welcome, a slide that is only mentioned ahead, slides during the prayer at the end.

## What these numbers do not say

- Recordings only. Nobody has watched it run a room.
- In the 19 talks the decks had only slides that were really shown. In the 26, two slides of other weeks were added to each.
  A deck with more leftovers is harder.
- Mostly one speaker, and the sound of the livestream.
- When a talk began and ended was given by hand. In Seeker the whole-service listener decides that, and it makes mistakes of
  its own.
- Every slide had a picture. Following by the words alone (`withoutPictures: words`) was not measured for announcements.
- Seeker's version does some things that no replay shows: it stays quiet for five seconds after a person moves, and doesn't
  go back to the slide they left until the model has agreed with them once. It waits 8 s for an answer instead of 30 s, and
  doesn't send a failed question again but asks a new one two seconds later.

## Sermons

The same method was on the right slide about 74 % of the time in sermons, where 80 % was asked for. That is not good enough yet,
so there is no setting for it. The prompt and the rules for each part of the service are in
[`src/speaker/rules.ts`](../../../src/speaker/rules.ts); a sermon would be one more entry there and one more setting.
