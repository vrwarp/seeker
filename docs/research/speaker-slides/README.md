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

## Where the announcements end and the sermon begins

A prayer usually lies between them, but not every prayer or amen ends the announcements. So the model also gets the first two
slides of the sermon, and is told what they are. Two answers in a row that name one of them mean that the sermon has begun.

On 19 Sundays of 2021 this never happened before the announcements were over. On 16 of them it came no later than 15 seconds
after the operator put up the first sermon slide; the others were 28, 37 and 113 seconds late. The mark set before the test was
17 of 19, so **it missed the mark by one**. The wording was changed twice on these same Sundays, so new ones may go worse.

Seeker's code was run with the answers recorded in that test: 5,171 questions with the same text, and the same slide changes and
hand-over on all 19 Sundays. An answer that moved nothing had not been recorded and was taken to name the slide that was up.

The listener's own rules, on the same words, began the sermon during the announcements on 2 of the 19 Sundays, 47 and 257
seconds before their end. While the model answers, those rules wait, except that 20 minutes of talk count as the sermon. Ten
minutes, the usual limit, would have been too short here: on 7 of the 19 it took longer than that until the sermon began. That
limit still holds once the model hasn't answered for a minute.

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
