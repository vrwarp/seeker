# Seeker and ordo

24 December 2026. [ordo](https://github.com/vrwarp/ordo) was read at commit `f0fdf44` (version 0.16.0). File and
line references below are to that commit. What the driver relies on, quoted from ordo's source, is in
[`src/presenter/ordo-api.md`](../../src/presenter/ordo-api.md).

## Summary

Seeker can follow and drive a service running in ordo today, from outside, with `presenter.kind: ordo`. That
needed no change to ordo. It is the right shape for trying Seeker against ordo and the wrong shape for keeping:
ordo's design makes the operator PC, not the hub, the authority over the screens, and an outside program that
sends commands to the hub has to work around that. The integration ordo's own design points to is a control
surface inside the operator window. That is a change to ordo and is proposed here, not made: this session
could read ordo but not push to it.

## What ordo gives an auto-operator

Everything Seeker needs is already in ordo's live state, with no library fetch while a service runs.

| Seeker needs               | ordo has                                                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------------------------------- |
| The slides and their words | `state.resolved` (the frozen playlist: presentations, sections, slides, text, speaker notes) and `state.cues` |
| What is on screen          | `state.live`, and per screen `health.summary[*].live`, once a second                                         |
| To show a slide            | the `go { cueIndex, at }` event, absolute                                                                     |
| To know a person moved     | every `live.delta` carries the id of the command that caused it; one that is not Seeker's is someone else     |
| Speaker notes as cue text  | `Slide.notes`                                                                                                 |
| A test double              | the real hub, in process (`createHub()`) or as a child process; no package is published                       |

Two properties of ordo shape any integration.

**The operator PC is the authority when it matters.** If the operator window loses the hub for five seconds
during a service, or the service was started without the hub, the PC reduces events itself and feeds the
screens directly; the hub is ignored until it catches up or the service ends (`liveCore.ts:390-397`,
`link.ts:122-138`). A program that keeps sending commands to a reachable hub in that state raises the hub's
sequence with states no screen is showing, and can make the screens jump when the two meet. ordo's design names
this hazard for phone remotes (`docs/design/28-mobile.md:1454`).

**Cue numbers move.** Cues are numbered across the whole playlist and renumbered when the operator edits an
item mid-service, so a cue index is valid only against the state it was computed from.

## Four ways in

### A. A control surface inside the operator window

ordo already has one place where the keyboard, a Stream Deck and MIDI become actions: three drivers in
`packages/surfaces`, hosted by the operator app, all calling one `dispatch`. A fourth driver that listens and
follows would inherit what the other three get for free: the action goes through `LiveCore.submit`, which does
the right thing whether the hub is connected, lost, or was never part of the service. A person's key press and
the driver's command pass through the same single-threaded core, so they cannot cross. The PC is also the
machine with the audio input, and the operator page already has `microphone=(self)`.

What it needs in ordo:

- a driver and its tests in `packages/surfaces`, constructed and fed in `apps/operator/src/services/surfaces.ts`;
- audio capture on the main thread and the model connection in a worker, per ordo's own rules for workers and
  error budgets (`docs/design/25`);
- a way to reach the model: the operator page's content security policy is `connect-src 'self'`
  (`apps/hub/src/static.ts:62-78`), so either that list grows by one host or the hub relays;
- the key kept off the browser: the hub holds it (an internal settings row, like the PIN hashes) and hands the
  page a short-lived token. The Live Interactions API has exactly this (`POST /interactions/{id}/auth_tokens`,
  30 minutes by default), and Seeker's client already implements the call;
- settings, an on/off action that keys and Stream Deck can bind, a status chip, and the documents ordo's
  conventions require (a PRD section, a design note, an ADR).

It also has to degrade to "people only" without a dialog when the internet is gone, since ordo promises that a
service survives losing it.

### B. A service on the hub

The hub runs on a NAS with no microphone, its live process is deliberately minimal, and a hub that originates
commands is the hazard described above. It is useful only as the helper for A: keeping the key, minting
tokens, or relaying the model connection so the page's policy stays `'self'`.

### C. An external program that signs in to the hub (built)

`presenter.kind: ordo`. Seeker signs in with the operate PIN, opens the same WebSocket an operator window
does, and sends `go`. No change to ordo. To live with the authority model from outside, the driver
([`ordo.ts`](../../src/presenter/ordo.ts)):

- sends only while the hub's own health reports show the audience screens connected, on the hub's bus, and
  showing what the hub thinks is live, and have done so for a few seconds; otherwise it refuses, and Seeker
  treats the refusal as "the desk is in charge";
- never sends a relative move, and resolves the cue again by playlist item and slide id each time it sends;
- recognises its own commands by id and reports every other change as a person's;
- never retries a refused PIN: the hub locks an address out after five wrong ones in fifteen minutes.

Three holes remain that only A or D closes:

- The operator's Space is the relative `next`, and the protocol has no compare-and-set. If Seeker's `go(n+1)`
  and a person's `next` cross on the way to the hub, the service lands on `n+2`. Seeker's yield window makes
  this unlikely and its reconcile loop notices it, but it can happen.
- For up to about two seconds after the PC takes over, until a screen's next health report arrives, the rule
  still passes and a command would be sent.
- The hub does not say which computer a screen is on. If an audience screen on another machine (a stream PC)
  stays on the hub while the venue PC, cut off, runs the room, the rule passes.

### D. Requests relayed to the operator's core

What ordo's design asks of any remote (`docs/design/28-mobile.md`, section 11): the outside program does not
command the hub; it sends an intent that the hub relays to the operator PC's core, "which decides them like a
Stream Deck press: absolute intents with an expected position, a short expiry, no replay, a visible owner". For
Seeker this keeps the program separate (its own process, its own machine if wanted) while putting the decision
where A puts it. It needs a protocol addition in ordo and an ADR.

There is also a path that needs no code at all: ordo's Web MIDI driver ships a "ProPresenter 7 standard layout"
preset, so a virtual MIDI port on the operator PC reaches the operator's own dispatch. It is one-way and
note-per-action, which fits "next" better than "show slide 14", so it was not pursued.

## Recommendation

1. **Now:** use C to find out whether Seeker is worth integrating. Run it disarmed beside a real ordo service;
   it reads the service and the operator's moves from the hub, changes nothing, and `seeker score` says how it
   would have done.
2. **If it earns its place:** build A, with the hub as key-keeper (the small part of B). It is the only shape in
   which automation and the people at the desk cannot fight, and the one ordo's architecture already has a slot
   for. D is the alternative if Seeker should stay a separate program.
3. **Either way**, Seeker's deciding parts move as they are. `src/core` (tracker, guards, screen check), the
   prompt builder and the spoken-cue parser are plain TypeScript with no Node dependencies. The protocol client
   needs the browser's `WebSocket` and `fetch` in place of `ws` and `node:https`, and token authentication in
   place of the key header. Capture becomes `getUserMedia` with a worklet that produces the same 100 ms frames.
   The engine's arbiter would shrink: inside the operator, ordo's core is the arbiter.

## What was and was not verified

The driver is tested against a stand-in hub in the unit tests and against real hubs started from ordo's source
([`test/live/ordo.live.test.ts`](../../test/live/ordo.live.test.ts)), with ordo's own output and stage windows
running in a headless browser and its operator app driving them. That included the case that matters: with
the PC forced into authority, the driver stood down within half a second and its `goTo` refused; and, sent on
purpose around the driver, three commands to the hub made the room jump when the two met again, which is the
hazard the rule exists for. The driver notes list everything the real hub confirmed and ten things it did
not, among them HTTPS behind a reverse proxy and any ordo version but 0.16.0.

It has not been run in a venue. Options A and D are designs read out of ordo's source and documents; none of
their code exists.

## For the owner of both repositories

- Whether automation belongs inside the operator (A) or beside it (D). ordo's documents lean to D for phones;
  A is closer to how Stream Deck and MIDI already work.
- Whether the model's host may be added to the operator page's `connect-src`, or everything must relay
  through the hub.
- ordo promises a service that survives without the internet. A follow feature cannot; it can only step
  aside cleanly. Whether that is acceptable in ordo proper, or is a reason to keep Seeker outside it.
