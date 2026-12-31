# Seeker

Seeker listens to a live service and keeps the right slide on the screen: lyrics during the songs, the
preacher's slides during the sermon. A person at the desk stays in charge the whole time.

It is built around [Gemini Live Duplex 1](docs/research/gemini-live-duplex-1.md) (`gemini-live-duplex-1`),
Google's full-duplex model, which hears a continuous feed without waiting for silences, and around
[Pi Durable](https://pi.dev/durable), which keeps a service's state on disk so that a crash mid-service
resumes where it stopped. Every piece is swappable from one configuration file.

> **Status, 25 December 2026.** This is a ground-up rebuild (the earlier Python version is in
> git history, at `legacy/python` in commit `d09e2be`). Every piece has tests, the Duplex 1 client is
> checked against Google's own SDK and against the real endpoint's error behaviour, and the
> whole path runs end to end against a stand-in for Google's API. Six sessions against the real model, on 24 and 25 December 2026, each a
> half-minute reading of four lines: the protocol worked as built, the transcript of the room was accurate,
> prompt and true to the voice, and the model never once called the function
> ([details](docs/design/duplex-1-rebuild.md#the-real-runs)). For lyrics, then, the model listens and Seeker's
> own tracker changes the slides. **It has not heard singing, run for longer than a minute, or driven a real
> ProPresenter**: see [What still needs a real room](#what-still-needs-a-real-room) before trusting it with a
> service.

**Seeker Sync**, a smaller app in [`sync/`](sync/README.md), only shows whoever runs the slides where the preacher is in the
script. It runs on Seeker's engine, needs no presenter and changes no slides.

## See it in one minute

Needs Node 22.19 or newer and pnpm. Nothing else: no key, no microphone, no ProPresenter.

```bash
pnpm install
```

```bash
node bin/seeker.mjs demo
```

Open `http://127.0.0.1:8484` for the operator console and `http://127.0.0.1:8484/screen` for the slides. A
scripted "room" sings a hymn and then someone gives a short talk; the real lyric tracker, safety guards and
console do the rest.

![The operator console during the demo: armed, slide 4 of 6 on screen, what was heard, the tracker's view and why each slide changed](docs/images/console.png)

## How it works

```
 room audio ──▶ brain (Duplex 1) ──▶ "show slide 4" ──────────────┐
 16 kHz PCM      │   function call or spoken number               ├──▶ arbiter ──▶ presenter
                 └─▶ words heard ──▶ follower ──▶ timekeeper ─────┤    (guards)    (ProPresenter)
                                 (where are we) (when to switch)  │                     │
                                              person at the desk ─┘                     │
                          reconcile loop ◀── what is really on screen ◀─────────────────┘
```

- **Three ways to a slide change, one gate.** The model can call `show_slide`; it can say "slide 4", which
  Seeker reads from the model's own transcript; and a deterministic tracker follows the words the room is
  heard to sing or read. Duplex 1's function calls are documented as sometimes "delayed or skipped", and in
  six real sessions there were none, so no single path is trusted. All three, and every button, go through
  the same arbiter.
- **Lyrics change as a person would change them.** The tracker puts up the next slide as the last words of
  the one on screen are sung, not once the next line is under way. It allows for a word the transcript drops
  and follows the singing to any slide of the song when it leaves the plan. Once the plan has been wrong it
  shows ahead only the rest of the section being sung, until the plan holds again; a chorus nobody planned
  costs two late slides.
- **Following and timing are two parts.** The follower says where in the song the room is; the timekeeper says
  when to switch, now or at a time to come. Each can be swapped by its own line in the configuration, and
  [`seeker golden compare`](golden/README.md#comparing) measures combinations of them. Together they are what the
  journal calls `tracker`. A switch planned for later is dropped when a person changes the slide first.
- **The model's number is a late one.** Duplex 1 says a slide's number once the slide has been sung. Seeker
  has usually moved on by then, so a number for the slide just left is not allowed to send the screen back.
- **The person wins.** Seeker keeps reading the slide that is really on screen. A change it did not ask for
  is the operator: Seeker re-anchors there and keeps its hands off for a few seconds. A slide asked for from
  Seeker's own console counts the same, and someone who goes on to the next slide early is not pulled back.
- **Watching only, until armed.** Disarmed, Seeker changes nothing and records what it would have done.
  Afterwards `seeker score` compares that with what the operator did.
- **Words, not only numbers.** Slides are asked for by number, so each time a slide comes up Seeker compares
  the words the presenter says are on screen with the slide it expected. If they are another slide's, the
  presenter is counting differently from its own list: Seeker says so and stops changing slides.
- **One model session per item.** Duplex 1 cannot be given new text mid-session, so each song, and the
  sermon, gets its own session whose instruction holds that item's slides. Seeker moves on when the operator
  opens the next deck.

The design, the evidence behind it and the open risks are in
[docs/design/duplex-1-rebuild.md](docs/design/duplex-1-rebuild.md).

## The pieces

Each row is one interface in [`src/core/types.ts`](src/core/types.ts) and one section of the configuration.

| Piece      | What ships                                                                                         | Configure with |
| ---------- | -------------------------------------------------------------------------------------------------- | -------------- |
| Audio      | a sound device or any file or stream (through ffmpeg), WAV and raw PCM, stdin, generated audio     | `audio:`       |
| Brain      | Gemini Live Duplex 1; [a listener on this computer](ears/README.md), without a key; a scripted one | `brain:`       |
| Follower   | the lyric tracker: compares the last words heard with every slide's                                | `follower:`    |
| Timekeeper | switches as a slide's last words are heard, or once the words are on another slide                 | `timekeeper:`  |
| Inputs     | slides from the presenter, lyric sheets, sermon notes, arrangements, one plan file                 | `plan:`        |
| Presenter  | ProPresenter 7; [ordo](https://github.com/vrwarp/ordo); an in-memory one drawn by the console      | `presenter:`   |
| Record     | Pi Durable store (state, record, copilot); JSON-lines journal; optional audio recording            | `data:`        |
| Interface  | web console, command line, a copilot you can ask in plain words                                    | `console:`     |

## Following a real service

1. Copy [`seeker.config.example.yaml`](seeker.config.example.yaml) to `seeker.config.yaml` and edit it. Put
   the Gemini key in the environment (`GEMINI_API_KEY`), not in the file. On a Mac with Apple silicon you can do
   without a key for songs: [install the listener](ears/README.md) and set `brain.kind: ears`. With ordo it can follow
   [the whole service](#the-whole-service) that way.

   For the sound, bring a feed from the mixer (an aux or matrix send with the singers and the speaker in it) into the
   Mac through a sound card. Sound from a card needs ffmpeg (`brew install ffmpeg`); `node bin/seeker.mjs devices` lists
   the inputs, and `audio.device` picks one. macOS asks once whether the terminal may use the microphone: say yes.

2. In ProPresenter: Settings > Network, turn on **Enable Network** and note the port. With ordo: put its address and the
   operate PIN under `presenter`, as the example shows.
3. Optionally write a plan for the service: see [Inputs](#inputs-slides-lyrics-notes). Without one, Seeker
   follows whatever deck ProPresenter has live, using the deck's own text.
4. Check everything, without changing a slide or opening a billed session:

   ```bash
   node bin/seeker.mjs doctor
   ```

   It checks the listener, or the key and, separately, that a WebSocket reaches Google: some proxies and firewalls pass
   ordinary requests and drop WebSockets, and Seeker cannot listen through those.

5. Follow the service:

   ```bash
   node bin/seeker.mjs run
   ```

   Seeker starts **watching only**. Open the console, watch it follow, and arm it when you trust it. Ctrl+C
   or the console's Stop ends the service.

If the machine or the program dies mid-service, run the same command again: Seeker resumes on the same item,
armed as it was, and tells the model which slide is showing. When it follows the whole service, it also remembers
which part it was and since when, so a restart in the middle of the sermon still ends with the sermon. `--fresh` starts over instead.

To measure Seeker and your operators on videos of past services, see
[golden and tuning sets](golden/README.md).

Other commands: `seeker plan --prompt` shows the plan and exactly what the model will be told;
`seeker devices` lists audio inputs; `seeker score JOURNAL` scores a past service.

## The whole service

With `brain.kind: ears` and `wholeService: true`, one listener follows the service from the first song to the blessing
and not only the song that is open:

| When                      | What Seeker does                                                                                                    |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Before a song             | Opens it on its first slide before it is sung, but not while somebody is still talking                              |
| The offering is announced | Puts the offering slide up, then the next song's first slide                                                        |
| A slide looks wrong       | Puts up the one that is clearly sung, or in a pause none, by [many weak signs together](ears/README.md#the-watcher) |
| The band leaves the sheet | Goes along when a slide that has followed here before, today or on an earlier Sunday, is plainly heard              |
| A song sung before        | If you [turn it on](ears/README.md#a-look-back-before-the-service), expects what the band usually does with it      |
| Announcements             | Opens their deck and leaves the screen to whoever makes them, unless you [let it follow](#the-announcements-slides) |
| The sermon begins         | Opens the sermon's deck on its first slide and **touches nothing until the sermon is over**                         |
| The sermon is over        | Takes the screen back when the next song comes, or opens the communion deck                                         |
| Communion                 | Keeps the song's words off the screen while communion is explained                                                  |
| The blessing              | Opens its deck; without one, takes the last song's words off                                                        |

It needs three things:

1. **ordo.** Seeker reads the running order from it. ProPresenter does not give Seeker one yet, so with ProPresenter people
   open every item and Seeker follows the song that is open.
2. **The word recognizer**, a second small model that hears what is said: see
   [the listener's instructions](ears/README.md#the-whole-service).
3. **Items it can tell apart.** An item called Offering, Announcements, Sermon, Communion or Benediction is known by its name.
   The longest deck without such a name after the first song is taken for the sermon. A plan can say it instead:

   ```yaml
   items:
     - kind: other
       title: QR code
       slides: presenter
       part: offering # offering, announcements, sermon, communion, blessing, end or special
   ```

   **Something that takes a while and isn't on every Sunday**, such as a baptism or a reading, needs `part: special` if it
   comes in one of these two places:
   - Between the last song before the sermon and the announcements. The screen goes blank after the song, and only the
     announcer's greeting opens the announcements. If no greeting is heard, talk 25 minutes after the song counts as the
     sermon.
   - After the last song of all, before the blessing. Only the words that open a blessing count then. Communion in that place
     has the same effect without being marked.

   Without the mark, Seeker takes the first prayer or talk there for the announcements or the blessing. `doctor` names every
   unmarked item in these places.

`node bin/seeker.mjs doctor` prints how Seeker reads the running order. **Read that line before every service**: a wrong
sermon item means a wrong hand-over. A person who changes a slide or opens another item is always followed, and Seeker keeps
its hands off for five seconds.

Arm it before the sermon begins. If it is armed later, it opens the sermon's deck then, unless somebody has opened something else
in the meantime.

This has been tried on recordings only, never in a real service. Let it watch a service beside the operator before it is armed.
[What it got right and wrong](docs/research/whole-service/README.md) on 38 services it had not heard before: for example, it handed the
screen to the preacher at the right time in 33 of 38 and took it back in 31. The rules in Seeker are written anew from the ones
measured there, which had some refinements for songs that Seeker does not have.

### The announcements' slides

Seeker can also move the announcements' slides, by what is said. This is off unless you turn it on, and it has **never been
used in a real service**. On recordings of 26 talks it was on the same slide as the operator 95 % of the time when up to 10
seconds of lateness are allowed, and 80 % when none is ([results and limits](docs/research/speaker-slides/README.md)).

**It sends the slides of that deck (pictures and words), the first two slides of the sermon's deck, and the transcript of
the announcements to Anthropic**, whose model Claude Haiku 5.5 says which slide should be up. The transcript goes on until
the sermon has begun, so the prayer in between is in it. No sound is sent, and nothing from the rest of the service. Think
of names on a prayer list before you turn it on. Add it to the whole service:

```yaml
brain:
  kind: ears
  wholeService: true
  announcements:
    keyEnv: ANTHROPIC_API_KEY # the variable that has the key; or keyFile: a file with nothing else in it
    maxUsd: 0.25 # for one service; a talk cost about 2 cents
    # text: announcements.txt # what the speaker was given to read, this week's; stays on this computer
    # pictures: slides/announcements # a folder with one picture for each slide, in order
    # withoutPictures: words # go by the words alone where a slide has no picture; not measured
```

- **Pictures.** ordo has them for PDF pages, for PowerPoint slides shown as pictures, and for slides that are one big
  picture. It draws other slides itself, and there is no picture of those to fetch. If any slide has none, Seeker says
  so and doesn't ask Claude. Then export the slides as images into a folder, or choose `withoutPictures: words`.
  Pictures are made small with ffmpeg, which has to be installed.
- **Slides that are only a picture**, as PDF pages are in ordo, have no words Seeker could go by. Claude reads them off the
  pictures once, at the start of the service, for about 0.3 cents a deck. What it read is kept in the data folder
  (`slide-words`), so the same slides aren't sent for that again. If it fails, the slides are followed without words, which is
  less good, and the console says so.
- **The speaker's text.** If you have what the speaker was given to read, save the part with the announcements as plain
  text, a paragraph for each item with empty lines between them, and name it with `text`. Seeker then follows the slides on
  this computer by loosely comparing words, so paraphrasing is fine, and counts Claude's answers as further evidence. On 16
  recordings that was right 97 % of the time instead of 96 %. The text is not sent to Anthropic. A file older than six days
  is taken for last week's and not used.
- **Without such a text**, Claude is asked once, at the start of the service, what will probably be said with each slide. That
  takes the words of the slides only and costs about 0.2 cents. It is used on this computer while Claude doesn't answer, and for
  nothing else. It is kept in the data folder (`slide-said`), so a restart doesn't ask again. If it fails, the console says so
  and the slides' own words have to do.
- **A person goes first.** After they move a slide, Seeker does nothing for five seconds and goes on from there.
- **The first slide waits for the first item.** It is usually a welcome, and Claude's answers move it only after somebody has
  said something like "first of all", "this coming" or "let you know", or half a minute after the first answer that wanted to.
  The phrases are English and were written with one announcer in mind: with a host who says none of them, the first item can
  come up to 30 seconds late. Where this computer follows by the speaker's text, nothing waits.
- **It also notices when the sermon begins**, and opens its deck: two answers in a row that name one of the sermon's
  first slides. The listener on this computer watches for it too, and whichever is first counts. If ordo has no picture of
  those two slides, or Anthropic doesn't answer, the listener does it alone. Opening the sermon yourself always works.
  Before Claude's two answers open the sermon, it is asked whether somebody is praying, with the last 40 seconds of the
  transcript. While they are, the sermon waits, and it is asked again every four seconds. Without an answer it doesn't wait.
  In tests this helped on the one Sunday it was made for, which still opened up to 25 seconds early (the mark was 20), and did no
  harm on the others.
- **It ends** when the sermon begins or Seeker opens the next song. An answer that comes after that is not used.
- **If an answer hangs** for 2.5 seconds, the same question is sent once more beside the first, and the first answer counts. The
  one that is given up counts at the most it can cost.
- **If Claude doesn't answer** (no key, no network, the money spent), Seeker follows on this computer alone, and the console
  says so. On the same recordings that was right 93 % of the time with the text, 91 % with what Claude expected to be said (87 % on
  nine others) and 87 % by the slides' words alone (84 % on the nine). So without the text it is an emergency aid. It needs words
  on at least half of the slides.
- **If that isn't possible either**, the slide stays as it is and the console and journal say why (a single
  answer that fails is in the journal only): no key, no network, a slow answer, the
  money spent, or a prompt of more than 60,000 tokens.
- **While Seeker only watches**, it follows too and says which slides it would show. That also sends the slides and transcript,
  and costs the same. Use it to try this out beside the operator.

`node bin/seeker.mjs doctor` checks the key's place and the pictures, and sends nothing to Anthropic.

### The sermon's slides: an experiment

Seeker can try to move the sermon's slides too. **It did not pass its test**: on eight recorded sermons it was on the same
slide as the operator 78 % of the time, where 80 % was asked for, and it was ahead of them 15 % of the time, where 8 % was the
most allowed. Nearly all of that was within one Bible passage: the operator went back to its first slide after reading it, and
Seeker stayed on the last. It has never been used in a real service. Leave it off unless you want to try it with somebody at
the desk ([results](docs/research/speaker-slides/README.md#sermons)).

**It sends the slides of the sermon's deck (pictures and words) and the transcript of the whole sermon to Anthropic.** No sound
and no speaker notes are sent. Add it to the whole service, with or without `announcements`:

```yaml
brain:
  kind: ears
  wholeService: true
  sermon:
    keyEnv: ANTHROPIC_API_KEY # or keyFile, as above
    maxUsd: 0.25 # for one service, apart from the announcements' money; a sermon cost about 9 cents
    # pictures: slides/sermon # a folder with one picture for each slide, in order
```

While a Bible passage is read aloud, Seeker follows it word by word on this computer, and turns the slide as the last words are
read. It does that for slides that begin with a reference such as "John 3:16".

It begins when the sermon's deck is up and ends when the sermon is over. The preacher's last slide then stays up until the next
song. A person at the desk goes first, as with the announcements. Slides that are only a picture have their words read off them, as above. Every slide needs a picture. If one is missing, or the
key or the money is used up, the slide stays as it is, the console says why, and a person moves the slides.

If Claude doesn't answer twice in a row, Seeker bridges the gap with what it hears on this computer, and the console says so. A
Bible passage is still followed as it is read, and the very next slide comes up when most of its words were spoken. It never
skips a slide or goes back, so it gets stuck where the speaker leaves one out or a slide has fewer than three words. That helps for some minutes
([results](docs/research/speaker-slides/README.md#when-the-model-does-not-answer)); it is no way to do a whole sermon without
internet. When Claude answers again, it goes on from the slide that is up.

## Inputs: slides, lyrics, notes

A plan file names the parts of the service and where each part's words come from
([format and rules](src/plan/plan-file.ts)):

```yaml
title: Sunday Morning, 28 December

items:
  - kind: song
    title: Amazing Grace
    slides: presenter # the deck that is live when the song starts
    arrangement: V1, V2, C, V3, C x2 # a plan; the singing is the truth

  - kind: song
    title: Blessed Assurance
    lyrics: lyrics/blessed-assurance.txt # section headers, chord charts and ChordPro are understood

  - kind: sermon
    title: The Light Has Come
    slides: presenter
    notes: sermon/light.md # .md, .txt, .docx, .yaml, .json or the old .xml
    guidance: He tells a story before the first point.
```

- **Slides** come from the presenter and define what can be shown. Speaker notes on a slide, when the
  presenter has them, are taken as what will be said while it is up.
- **Lyrics** are a song's words when there is no deck, or for rehearsing without a presenter.
- **Notes** are the sermon manuscript or outline, laid over the slides: by "Slide 3" headings, one block
  per slide, or attached whole for the model to use.
- **Arrangements** say the order sections will be sung in. Seeker treats them as a prior: leaders repeat a
  chorus or jump to the bridge, and what is heard decides.

[`examples/rehearsal`](examples/rehearsal) is a complete, runnable set.

## The console

`http://127.0.0.1:8484` while Seeker runs: whether it is armed, what is showing and what is next, the slides
(click to show one), what it hears, why each slide changed or did not, the tracker's reasoning, the running
cost, and a drawer with every event. It listens on the loopback address only; to reach it from a tablet set
`console.host` and a `console.token`.

**Listen**, above the captions, plays the sound Seeker hears on the device the console is open on, to judge the slides
by ear. It is off until pressed, and says how far the sound is behind the slides. In the room, use headphones.

With `copilot.model` set, the console has a text box: "why did that slide come up early?", "go back one",
"stop changing slides for a minute". The copilot answers from the record and acts through the same arbiter
as everything else.

## Records

Everything goes under `data:` (default `.seeker/`):

- `seeker.sqlite`: the Pi Durable store. The state of the service, the record of every slide change, refusal
  and operator move, and the copilot conversation.
- `sessions/<time>/events.jsonl`: the journal, one event per line, with timings. `journal.verbose` adds every
  protocol frame.
- `sessions/<time>/audio.pcm`: the room audio, only with `journal.recordAudio: true`. Ask before you record
  people. A recording lets you replay the service against another prompt or model.
- `songs/`: with `brain.kind: ears`, the songs heard so far, to follow them better the next time. No sound is
  kept, but the lyrics are, so keep it private. [How it is used, and how to copy
  it](ears/README.md#it-remembers-songs).

## Cost and conditions of use

From Google's documentation on 2026-12-24; details and sources in the
[research report](docs/research/gemini-live-duplex-1.md).

- Duplex 1 bills **$0.09 per minute while connected**, silence included, plus thinking tokens: about $8 to $10
  for a 90-minute service. The console shows a running estimate and `engine.maxSessionMinutes` is a hard stop.
- Google says: "Don't use it in always-on applications: it listens continuously and can capture bystander
  audio and video, so notify end users and get any consent required by law." Seeker runs only while someone
  has started it, for one service. Telling the people in the room is your part.
- The free tier allows one session at a time and five a day, and its data may be used to improve Google's
  products. Seeker opens a session for each item of a service, so a service needs a paid key; five a day is
  enough to try it.
- Duplex 1 is optimized for English.

## What still needs a real room

These could not be established without a key and a sanctuary, and decide whether Duplex 1 is fit for this:

1. **Can it be made to call the tool at all?** In six real sessions it never did. It said the slide
   numbers, each one after its slide had been read; told not to speak, it said "show_slide(2)" instead of
   calling it; read to without pauses, it got as far as "slide" and stopped. The one setting that forces a
   call is refused for live sessions. Seeker's tracker, on the model's transcript of the same audio, had each
   slide up before or as its line began. What is left to try is asking the model outright, as Google's own
   example does, and that is the first of the next runs: `node test/live/listen.ts --matrix`.
2. **Does it follow sung lyrics** over a band? No public report covers music at all, and the first run was
   clear speech.
3. **Does it stay useful for 40 minutes** of one-way speech, and across the reconnect every connection needs
   within an hour?
4. **ProPresenter's slide numbering** when a song uses an arrangement or has disabled slides
   ([open points](src/presenter/propresenter-api.md#what-the-specification-leaves-open)). Seeker's check of
   the words on screen catches a wrong numbering, and `seeker doctor` runs it on the slide that is up, but
   only a real ProPresenter can show whether the numbering is right.

The way to find out is built in: run a service disarmed beside your operator with `journal.recordAudio`,
then `seeker score` the journal, change the prompt profile or the brain, and replay the recording.

`GEMINI_API_KEY=... pnpm test:live` checks the protocol against the real API and plays the model a
28-second reading of four lines. The two commands below are that listening run by itself, and the set of runs
the last ones called for. The report says, for each line, when its slide came up and what brought it up, then
lists every request for a slide with what was done about it, what the model said, and every kind of event the
server sent.

```bash
GEMINI_API_KEY=your-key node test/live/listen.ts
```

```bash
GEMINI_API_KEY=your-key node test/live/listen.ts --matrix
```

A run is about six cents on a paid key, or one of a free key's five sessions a day; `--matrix` is four.
Without a key, `--dry` plays the same runs to a stand-in that does what the real model did, to see a report
before spending a session on one:

```bash
node test/live/listen.ts --matrix --dry --speed 10
```

## Development

```bash
pnpm lint
```

```bash
pnpm typecheck
```

```bash
pnpm test
```

Seeker runs its TypeScript directly with Node's type stripping; there is no build step. Tests sit beside the
code (`src/**/*.test.ts`); whole-program tests are in [`test`](test). Those named `e2e` that need a browser use Playwright if there is one on
the machine and are skipped if not; `SEEKER_BROWSER_TESTS=1` makes that a failure, as in CI. The stand-in for Google's API is
[`src/brain/live/mock-server.ts`](src/brain/live/mock-server.ts), and its test connects Google's own SDK to it.
[`test/listen.test.ts`](test/listen.test.ts) plays the runs made against the real API to that stand-in, set to
behave as the real model did, so the session, tracker, arbiter and presenter are tested together against what
the model does and not what its guide says.

## Documents

- [docs/research/gemini-live-duplex-1.md](docs/research/gemini-live-duplex-1.md): the model, its API, cost,
  limits, benchmarks, first-week reports and alternatives, from live sources.
- [docs/design/duplex-1-rebuild.md](docs/design/duplex-1-rebuild.md): this rebuild's design and its reasons.
- [sync/README.md](sync/README.md): Seeker Sync, the preacher's script with the place in it
- [golden/README.md](golden/README.md): songs, slides and timing out of service videos, and how screens are measured
  against the singing.
- [docs/design/ordo-integration.md](docs/design/ordo-integration.md): driving ordo from outside (built) and
  following from inside ordo's operator window (proposed).
- [src/presenter/propresenter-api.md](src/presenter/propresenter-api.md) and
  [src/presenter/ordo-api.md](src/presenter/ordo-api.md): what each presenter driver relies on, quoted from
  the published specification and from ordo's source.
- [docs/design/gpt-live-pivot.md](docs/design/gpt-live-pivot.md) and the older briefings in
  [docs/research](docs/research): the history that led here.
