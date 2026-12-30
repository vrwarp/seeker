# Following the slides of somebody who speaks

Experiments of December 2026: can a small language model move the slides of the announcements by listening? It gets the
pictures of the deck and what was said so far, every two seconds, and names the slide that should be up. Part of Seeker as
[`brain.announcements`](../../../README.md#the-announcements-slides), **off unless you turn it on, and never used in a real
service**.

## Results

The measure is the share of the time on the same slide as the reference, with 10 seconds of lateness allowed. The mark to
pass, 85 %, was set before each test.

|                                     | With 10 s allowed | With none | Ahead of the reference |
| ----------------------------------- | ----------------: | --------: | ---------------------: |
| 18 made-up talks                    |            92.8 % |    ~ 65 % |                    4 % |
| 19 real talks of 2021 (156 minutes) |            93.2 % |    83.4 % |                  4.7 % |

In the real talks the reference is the person who ran the slides. Half of the changes came within 4.6 s of theirs, nine of ten
within 9.9 s. The model went back a slide 14 times, the person twice. All 19 talks together cost $0.43, about two cents each,
and no prompt was longer than 10,000 tokens.

Mistakes seen: the next slide during a general welcome, a slide that is only mentioned ahead, slides during the prayer at the end.

## What these numbers do not say

- Recordings only. Nobody has watched it run a room.
- The decks had only slides that were really shown. A deck with leftovers is harder.
- Mostly one speaker, and the sound of the livestream.
- When a talk began and ended was given by hand. In Seeker the whole-service listener decides that, and it makes mistakes of
  its own.
- Every slide had a picture. Following by the words alone (`withoutPictures: words`) was not measured for announcements.
- Seeker's version is written anew from the experiment's. It uses the same model, prompt and rules, and differs in
  this: it stays quiet for five seconds after a person moves, doesn't go back to the slide they left until the model has
  agreed with them once, waits 8 s for an answer instead of 30 s, and doesn't send a failed question again.

## Sermons

The same method was on the right slide about 74 % of the time in sermons, where 80 % was asked for. That is not good enough yet,
so there is no setting for it. The prompt and the rules for each part of the service are in
[`src/speaker/rules.ts`](../../../src/speaker/rules.ts); a sermon would be one more entry there and one more setting.
