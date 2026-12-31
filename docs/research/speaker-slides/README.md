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

## The welcome

The first of these mistakes has its own rule. While the first slide is up for the first time, the model's answers do not move it
until a phrase that opens an item was said since the talk began, such as "first of all", "this coming" or "let you know". Thirty
seconds after the first refused move it goes through all the same. A person, the hand-over to the sermon and the follower on
this computer do not wait for it.

On the saved answers of the 45 real talks, counting the seconds with a wrong slide and allowing a change to come 10 seconds late:

| Talks | wrong before | wrong with it | better | worse |
| ----- | -----------: | ------------: | -----: | ----: |
| 19    |       33.2 s |        29.2 s |      7 | 1 (by 4 s) |
| 26    |       18.8 s |        17.5 s |      2 | 0 |

Seeker's own code makes the same changes there, within two seconds.

Because the model is told how long the first slide has been up, ten of the 19 talks were also run with live answers, with and
without the rule in the same minutes: the eight where it had acted, and the two where it came closest. The mean was 34.6 seconds
wrong with it and 39.6 without. On six talks the first change came later with it, which saved 42 seconds in all, though one of
them got 8 seconds worse and one 2. The other 8 seconds are the model answering differently from one time to the next.

This is no fair test. All of these talks had been used before, and nearly all are by one announcer. The phrases are English and
were written with that announcer in mind, after reading the beginnings of six of the 19 talks. Another host who says none of them
gets the first item up to 30 seconds late.

## Slides that are only a picture

In all these experiments the words of the slides came from a text reader beside Seeker. In ordo a page of a PDF is one picture
without any words. Seeker therefore has the model read the words off the pictures, once for each deck. On three real decks with 47
slides, 99 % of the words were the same as the text reader's, and a deck cost 0.10 to 0.24 cents.

## Where the announcements end and the sermon begins

A prayer usually lies between them, but not every prayer or amen ends the announcements. So the model also gets the first two
slides of the sermon, and is told what they are. Two answers in a row that name one of them mean that the sermon has begun.

On 19 Sundays of 2021 this never happened before the announcements were over. On 16 of them it came no later than 15 seconds
after the operator put up the first sermon slide; the others were 28, 37 and 113 seconds late. The mark set before the test was
17 of 19, so **it missed the mark by one**. The wording was changed twice on these same Sundays, so new ones may go worse.

Seeker's code was run with the answers recorded in that test: 5,171 questions with the same text, and the same slide changes and
hand-over on all 19 Sundays. An answer that moved nothing had not been recorded and was taken to name the slide that was up.

**Not into a prayer.** On one Sunday the two answers came during the prayer before the sermon, 216 seconds early. So the
model is now asked first whether somebody is praying at that moment, with the last 40 seconds of the transcript, and again every
four seconds until it says no. No answer counts as a no. The rule was replayed on 29 saved starts of the sermon from 19 Sundays,
six times with fresh answers, each counted one second after it was asked:

- That start came 15 to 25 seconds early instead of 216. The mark was "at most 20 seconds early", and **it was missed in 2 of
  the 6 repeats**, by 5 seconds: the prayer was over, and the guest was still being introduced.
- The whole gain rests on this one Sunday, and the rule was made for it.
- With the listener watching too, no other start moved by more than one second, except one that is now 20 instead of 26 seconds
  early.
- By the model alone, two starts came 16 seconds later, because of a prayer by the answers. The others moved by a second.
- On 17 more starts with real sound it was asked once, and answered no. That shows no harm, but it is no proof of the gain either.

Asked at 300 moments, half of them in prayers found by a rule, it disagreed with the rule 37 times. Read by one person after
the answers were known, about three of those were the model's mistakes.

**The listener on this computer** watches for the same moment ([`edge.py`](../../../ears/seeker_ears/edge.py)), and whichever is
first counts. It wakes when somebody says that the Word comes next, or introduces the preacher. The moment is then the first
words after the prayer, or after the way to the front. It listens from one minute into the announcements until the sermon, and
at no other time: awake through whole services it gave 18 false alarms in 14 of 51.

- On the same 19 Sundays it was in time on all 19, never before the announcements were over.
- On 9 Sundays that nobody had looked at before, it was in time on 7 and silent on 2. The mark was 8, so it missed by one. Its
  rules were improved after that, knowing those cases.
- With the final rules it finds the moment on 42 of all 45 Sundays and is silent on 3; one of the 3 has a video there. Most of
  these are not a test any more, because the rules were made while reading them.
- Before, any prayer or amen began the sermon, on 2 of the 19 Sundays in the middle of the announcements. That is no longer so.

As a last resort, 15 minutes of talk count as the sermon, or 20 while the model answers. It used to be ten, but on 9 of the 45
Sundays the sermon began later than that, at most 890 seconds after the announcements began.

## Following on this computer

[`loose.ts`](../../../src/speaker/loose.ts) follows without a model. Every slide has a bag of words: its own, and those of the
paragraph that fits it in the text the speaker was given, if there is one. Each word heard makes the slides likelier that have
it; once a second the talk may go on to another slide. The model's answers can be added as evidence.

The settings were chosen on 17 talks and checked on 16 others, with two unused slides in each. These are the figures of
Seeker's code, with the model's recorded answers coming 0.7 s after each question:

| 16 talks                                  | With 10 s allowed | With none | Ahead |
| ----------------------------------------- | ----------------: | --------: | ----: |
| This computer, with the text and Claude   |            96.7 % |    82.5 % | 0.9 % |
| Claude alone                              |            95.6 % |    79.5 % | 0.7 % |
| This computer, with the text              |            93.4 % |    80.4 % | 1.9 % |
| This computer, with [what will probably be said](#what-will-probably-be-said) | 91.3 % | 78.0 % | 3.0 % |
| This computer, only the slides' words     |            86.6 % |    74.1 % | 4.1 % |

**With the real model**, the words coming in at the pace they were spoken, the first row was 96.2 % with 10 s allowed, 80.8 % with
none and 1.5 % ahead. The marks set before were at least 95.0 %, at most 2 % ahead, and no more than half a point below Claude
alone. All 2,949 questions were answered, half of them within 0.6 s, the slowest in 4 s; together they cost $0.27. The worst Sunday
was 86.8 % right and 13.2 % ahead, where Claude alone had been right 89.1 %.

- One point more than Claude alone is little on 16 talks. On the 17 talks of the settings it was 92.9 % against 91.8 %.
- In the experiment, on 9 further Sundays, the slides' words alone reached 83.4 %, below the mark of 85 %. So without the text it
  is only an emergency aid, for when Claude doesn't answer.
- Claude is still asked by the slide it would show itself, not by the one on the screen, until a person moves. So its answers
  are the same as if it were alone, and stay evidence of their own.
- How often words are said in general comes from a short list ([`common-words.ts`](../../../src/speaker/common-words.ts)): counts
  of ordinary words from the 17 talks, without names.

### What will probably be said

Announcers rarely use the words on the slide. If nobody has given their text, the model writes 60 to 90 words for each slide before
the service: how the item will probably be put. It sees the words of the slides and nothing else. On this computer a word from there
counts half as much as one on the slide. With the model silent all the time, by Seeker's code:

| Right with 10 s allowed / ahead           | Slides' words only | With what will probably be said |
| ----------------------------------------- | -----------------: | ------------------------------: |
| 17 talks the settings were chosen on      |    83.3 % / 10.9 % |                  86.9 % / 7.9 % |
| 16 others                                 |     86.6 % / 4.1 % |                  91.3 % / 3.0 % |
| 9 more                                    |     83.9 % / 4.8 % |                  86.7 % / 4.4 % |

- In an outage of one minute, on 9 talks, 70.4 % of that minute was right instead of 67.0 %. Three talks were better, two worse.
- **It is not used while the model answers**: there it added nothing. With recorded answers the slides are the same as without it.
- The first version was right only 84.4 % on the 9. "Sunday" or "website" were not in the list of ordinary words, and such a text
  has them with every slide. A second list was then made from the 17 talks, and the others looked at a second time. All of these
  talks had been used before.
- One text was written for each deck. How much another one would change was not measured.

## What these numbers do not say

- Recordings only. Nobody has watched it run a room.
- In the 19 talks the decks had only slides that were really shown. In the 26, two slides of other weeks were added to each.
  A deck with more leftovers is harder.
- Mostly one speaker, and the sound of the livestream.
- When a talk began and ended was given by hand. In Seeker the whole-service listener decides that, and it makes mistakes of
  its own.
- Every slide had a picture. Following by the words alone (`withoutPictures: words`) was not measured for announcements.
- Seeker's version does some things that no replay shows: it stays quiet for five seconds after a person moves, and doesn't
  go back to the slide they left until the model has agreed with them once. It waits 8 s for an answer instead of 30 s. A
  question that was turned away (429 or 529) is sent again once, after half a second, and one that hangs is sent
  [a second time](#when-an-answer-hangs) beside the first. After any other failure it asks a new one two seconds later.

## When an answer hangs

On a bad line an answer doesn't just get lost: it hangs, and no new question is asked for 8 seconds. So a question that has no answer
after 2.5 s is sent once more beside the first. The first answer counts, and the other question is given up. This holds for the
announcements, the sermon and the small questions with yes or no; not for what is asked before the service.

- There are never more than two at once, and the 8 s count from the first.
- If one of the two fails, the other is waited for.
- A question that was turned away is not doubled: whoever has asked too much should not ask more.
- It is only done if the money allowed for the service covers everything that is on its way. The one that was given up counts at
  the most it can cost, because nobody knows whether it was charged.

Seeker's own code with recorded answers, in real time, against a server on the same computer that let 10 % of the questions hang:

| Seconds of wrong slides in a talk | None hang | 10 % hang, asked once | 10 % hang, asked twice |
| --------------------------------- | --------: | --------------------: | ---------------------: |
| 19 talks                          |        30 |                    37 |                     33 |
| 26 talks                          |        18 |                    28 |                     21 |

33 of the 45 talks were better with the second question and 4 worse. When none hang, the slides are the same. All talks had been used before.
**The hangs were made up**: nobody has measured how often answers hang on a church's line. For sermons only the rule was tested, not
what it gains.

## Sermons

Harder: a sermon goes through its slides slowly, tells stories that fit several of them, and shows its title again at the end.
What was built is [`brain.sermon`](../../../README.md#the-sermons-slides-an-experiment), **an experiment that failed its fair
test and is off**.

| 8 sermons of 2021 that were not used before          | Was to be | On the operator's slide | Ahead of the operator |
| ---------------------------------------------------- | --------: | ----------------------: | --------------------: |
| Strict: the same slide at the same time              | 80 % / 8 % |              **77.7 %** |            **15.2 %** |
| With 10 s of lateness allowed                        |           |                  82.5 % |                       |
| Any slide of the passage that is being explained     |           |                  88.4 % |                 5.4 % |

Single sermons were between 68 % and 93 % right. On the 37 sermons it was made with, it was right 80 to 83 % of the time and
6.6 to 8.6 % ahead. Nearly all of the "ahead" in the test has one cause: a Bible passage takes several slides, the operator
went back to its first slide once it had been read, and the follower stayed on the last. The last row was worked out after the
test, so it explains the failure and does not undo it.

How it works, every four seconds:

- **A passage that is read aloud** is followed on this computer, word by word, much like a song
  ([below](#passages-that-are-read-aloud)). While that goes on, nothing else decides what is on the screen.
- **Then other words.** Three words in a row that only one slide has, three different times within 12 seconds, mean that slide is
  being read. It comes up without asking anybody.
- **Then the model** gets the deck, the transcript so far and the question. If it names another slide than the one that is up, it
  is asked twice more at once, and only three answers alike count.
- **Then rules.** A slide ahead needs some of its words in the last 20 seconds. It takes two such answers to go on by one or two
  slides, four to go further, and four or eight to go back.
- **The closing title** has two questions of its own, each answered with yes or no. Both have to say yes, three times in a row.

Before the sermon the model says once what each slide is there for: something to read, a point, a picture or a title.

The eight sermons cost $0.69 together. No prompt was longer than 17,000 tokens; at 60,000 it stops.

**Seeker's own code against the experiment.** Given the answers recorded in the test, Seeker makes the same slide changes at the
same times on all eight sermons. The recording has only what the three answers came to, and not the answers about the closing title:
those were taken to be yes where the experiment had shown it. Two example phrases in one of the closing questions were
replaced with made-up ones, and that wording was not measured.

### Passages that are read aloud

Reading from a slide is more like singing than like talking: the words are known, and so is their order. So
[`reading.ts`](../../../src/speaker/reading.ts) lays every word that is heard along the text of the slides that begin with a
reference such as "John 3:16". It asks nobody and needs no internet.

- A reading begins in the first eight words of a slide, or comes over from the slide before.
- It goes only to the next slide or within the same passage.
- A slide that stops in mid-sentence is left four words before its end. After a full stop it waits for the first three words of
  the next slide, because the preacher may stop there to explain.
- "Verse sixteen" shows the next slide at once if that is its first verse.
- Five seconds after the last word that was read, or eight after a verse was named, the screen is the follower's again, which has
  kept its own place all the while. The model is asked about that place and not about the slide that is read. It agrees too
  easily with the slide it is told is up: in a first version, a verse that was only mentioned brought up a slide, and it stayed for
  seven minutes.
- A slide that a person went away from is not brought back by its words until something else has moved.

Seven sermons of 2021 with a lot of reading in them, with live answers of the model, one run each. They had been used before, so
this is no fair test:

|                                                        | Without | With    |
| ------------------------------------------------------ | ------: | ------: |
| On the operator's slide                                |  81.6 % |  85.6 % |
| Ahead of the operator                                  |  10.3 % |   8.4 % |
| Another slide is up while a passage is read (526 s)    |    50 % |    18 % |

Most of the gain in the first row is one sermon whose follower happened to go astray in the run without. Leave it out, and it is
83.7 against 84.7 % on the operator's slide, and 7.8 against 8.9 % ahead. The last row does not depend on it (52 and 17 %).

### When the model does not answer

After two failures in a row Seeker bridges the gap with the words it hears on this computer. The slide on the screen becomes its
place, and only two things move it on:

- a passage that is read aloud, as above, but only on to the next slide. Now that slide stays when the reading is over;
- the very next slide, when it is no such passage, has at least three words, and at least 70 % of them were said in their order in
  the last 15 seconds. That is looked at every two seconds.

It skips no slide and goes back to none. A first version went back inside a passage when verses were read again, and stayed there
until the model answered; without that it was right 1 to 5 points more often. Jumps, and stepping over slides that are only a picture, were tried and gave too many wrong slides. With the
model's first answer the usual rules go on from there, with the words that were heard meanwhile. A person's click wins as ever.

Seeker's own code on 58 recorded sermons, with outages of 3 and 10 minutes put in at two places wherever there was room, 221 in all:

| During the outage, two halves of the sermons | Slide stays (before) | Bridge          |
| -------------------------------------------- | -------------------: | --------------: |
| 3 minutes: on the operator's slide           |         32 % and 39 % |   64 % and 65 % |
| 3 minutes: ahead of the operator             |           8 % and 8 % |    9 % and 12 % |
| 10 minutes: on the operator's slide          |         16 % and 15 % |   58 % and 56 % |
| 10 minutes: ahead of the operator            |           3 % and 4 % |     5 % and 7 % |

- In the five minutes after the outage it was 3 to 4 points more often right than without, with recorded answers of the model.
  With live answers, on twelve sermons and with that first version, it was right 62 % of the time against 58 %. One sermon made most of that difference.
- Without an outage it changes nothing: the same slides at the same times on all 58.

What that does not say: these sermons had all been used before, so this is no fair test. The outages were made up, and every
question failed at once; a real bad line lets them hang. An early version lost 8 points after the outage in the live run, because it
threw away words heard meanwhile. That was put right, and the live run repeated on the same six sermons and on six new ones. How
much "ahead" was to be allowed was changed after a first look. And it is no way to do without internet: over a whole sermon it was
right about 15 % of the time, because it gets stuck at the first slide it can't hear.

What is asked is in [`src/speaker/sermon-rules.ts`](../../../src/speaker/sermon-rules.ts), and the rules are in
[`src/speaker/sermon-place.ts`](../../../src/speaker/sermon-place.ts).
