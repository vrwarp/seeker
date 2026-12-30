# ordo hub: what the presenter driver relies on

Reference for `ordo.ts`. Everything below was read in ordo's source at commit **f0fdf44** (app version
0.16.0, `/home/user/vrwarp/ordo`) on 2026-12-24 and then tried against hubs started from that source.
Quotes are verbatim; `…` marks omitted siblings and doc comments. Paths are relative to the ordo
repository. Three sections matter most before a service: [who is in charge](#who-is-in-charge),
[what a real hub confirmed](#what-a-real-hub-confirmed) and [not confirmed](#not-confirmed).

ordo's packages are private and unpublished, so nothing is imported from it: the shapes below are
re-declared in `ordo.ts`, as far as the driver reads them.

## Addressing a hub

Every route is under `/api/v1` (`API_PREFIX`, `packages/protocol/src/api.ts:28`) and the socket is `/ws`,
on every host name the hub answers. The hub checks, in this order (`apps/hub/src/http.ts:142-202`; the
socket upgrade repeats the first two, `apps/hub/src/hub.ts:349-358`, `apps/hub/src/ws.ts:219-231`):

1. **Host**, else 421 `misdirected`. `apps/hub/src/net.ts:111-118`:

   ```ts
   export function hostAllowed(hostname: string, domain: string, extra: string[] = []): boolean {
     if (!hostname) return false;
     const d = domain.toLowerCase();
     if (hostname === d || hostname.endsWith(`.${d}`)) return true;
     if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true;
     if (hostname === '127.0.0.1' || hostname === '::1' || hostname === '0:0:0:0:0:0:0:1') return true;
     return extra.includes(hostname);
   }
   ```

   The driver sends the `Host` of the address it was given. Node does not resolve names under
   `.localhost` (`op.localhost` gave `ENOTFOUND` on the build machine), so the driver looks those up
   itself, as browsers do, and still sends the name.
2. **Origin** on writes and on the upgrade: absent is allowed, a present one must be the hub's own
   (`originAllowed`, `apps/hub/src/net.ts:69-83`; 403 `origin`, or HTTP 403 on the upgrade). The driver
   sends none.
3. **`x-ordo`** on writes from a signed-in session once the venue turns Phones on
   (`apps/hub/src/http.ts:194-200`, 403 `x_ordo_required`; `HEADER_CLIENT = 'x-ordo'`,
   `packages/protocol/src/api.ts:66`). The driver's one write is the sign-in, and it sends `x-ordo: 1`.

Errors are non-2xx with `{ "error": { "code": string, "message": string, ...extra } }`
(`apps/hub/src/http.ts:219-225`).

## HTTP

### `GET /auth/me`: the version to echo, and whose session the cookie is

Handler `apps/hub/src/routes.ts:506-518` (`version: APP_VERSION`; `APP_VERSION = '0.16.0'`,
`packages/protocol/src/index.ts:7`). Public. `packages/protocol/src/api.ts:51-58`:

```ts
export type AuthMeRes = {
  role: Role | null;
  setupRequired: boolean;
  version: string;
  domain: string;
  cap?: 'light' | 'view';
  caps?: SessionCap[];
};
```

The driver asks it before every attempt to open the socket: `version` goes into the hello, and `role`
says whether the session it holds is still good, so the PIN is sent only when it is not.

### `POST /auth/pin`: sign in

Handler `apps/hub/src/routes.ts:728-750`. `packages/protocol/src/api.ts:44,46` and the body the hub
validates, `apps/hub/src/routes.ts:96-98`:

```ts
export type AuthPinReq = { pin: string; remember?: boolean; cap?: SessionCap };
export type AuthPinRes = { role: 'operate' | 'edit'; cap?: 'light' | 'view' };

const PinBody = z
  .object({ pin: z.string().max(64), remember: z.boolean().optional(), cap: SessionCap.optional() })
  .strict();
```

The driver sends `{ "pin": "…", "remember": true }`. The session is the cookie `ordo_session`
(`COOKIE_SESSION`, `packages/protocol/src/index.ts:387`; set at `apps/hub/src/routes.ts:613-634`), 12
hours when remembered, sliding on use (`apps/hub/src/auth.ts:41-43`, `apps/hub/src/ws.ts:338-348`). A
remembered sign-in also sets `ordo_device`; the driver keeps and returns both.

- **The edit PIN signs in too** (`role: 'edit'`, `apps/hub/src/auth.ts:225-231`) but may not send live
  commands (`apps/hub/src/ws.ts:473-475`, `:516-517`). The driver refuses unless the answer says `operate`.
- **Wrong PINs are counted per client address.** `apps/hub/src/auth.ts:44-46`:

  ```ts
  export const RATE_WINDOW_MS = 15 * 60_000;
  export const RATE_PER_IP = 5;
  export const RATE_GLOBAL = 50;
  ```

  Five failures from one address within 15 minutes answer 429 `locked_out` (with `retryAfterS`) to every
  sign-in from that address for 15 minutes (`apps/hub/src/auth.ts:158-200`, `:428-436`). A success does
  not clear earlier failures. Seeker usually shares its address with the people at the desk, so the driver
  sends a refused PIN **once per driver** and never again; a 429 is remembered until it runs out.
- Other answers: 401 `wrong_pin`, 409 `setup_required` (no PINs set yet).

### `GET /settings/outputs`: which screens are audience screens

Handler `apps/hub/src/routes.ts:1424-1431` (any session; tokens are included for an operate session and
the driver discards them). `packages/domain/src/schemas.ts:1537-1541`:

```ts
export const OutputKind = z.enum(['output', 'stage']);
export const Output = z.object({
  id: Id,
  name: name(),
  kind: OutputKind.default('output'),
  …
```

The health report names screens but not their kind, and the authority rule needs to tell an audience
screen from the stage display. Read once at `connect()`, refreshed without waiting at every reconnect, and
kept up to date from `library.delta`.

In a production hub (two processes) sign-in and settings are answered by the library process; `/auth/me`
and the socket by the live process (`LIVE_API_PATHS`, `apps/hub/src/liveproc.ts:42-52`).

### `GET /files/:hash`: the picture of a slide

Read in ordo's source at commit **915b26f** (2026-12-30) and **not tried against a hub**. Only `slidePictures()` uses it, which
only `brain.announcements` asks for. The route (`apps/hub/src/routes-files.ts:52`, in the live process
`apps/hub/src/liveproc.ts:496`) gives a file of the content store by its SHA-256, 64 hex digits, to any signed-in session.

ordo has no route that draws a slide: its screens do that. So there is a picture only where a file shows the whole slide,
looked for in the frozen playlist in this order:

1. `slide.pptx.refMediaId` when `slide.pptx.show` is `picture`: a PowerPoint slide shown as its picture;
2. `resolved.prerenders`, the smallest for the slide, when the slide has `prerender`: the picture made ahead of a heavy slide;
3. `slide.imported.imageMediaId`: a page of a PDF, or a PowerPoint slide imported as a picture (`slideContent()`,
   `packages/domain/src/content.ts`);
4. the media of a picture object that covers the whole slide, when there is nothing else on it but text.

A media id is looked up in `resolved.media`: `delivery`, else `original`, for a picture, `poster` for a clip. Text that ordo
writes on top is not in the picture; the slide's words are sent beside it.

## WebSocket `/ws`

JSON text frames, every message `{ t, v: 1, … }`. The session travels in the upgrade's `Cookie` header
(`apps/hub/src/ws.ts:232-238`). Client messages are validated with zod; one that fails is **dropped
without an answer** (`apps/hub/src/ws.ts:444-455`). A socket may send 64 KiB per message and a burst of 50
messages refilled at 50 a second, else `bye 'rate-limited'` and close 1008
(`apps/hub/src/ws.ts:41-44`, `:301-331`).

### `hello`, `welcome`, `bye`

`packages/protocol/src/index.ts:119-140`, `:220`, `:257`:

```ts
export const Hello = z.object({
  t: z.literal('hello'),
  v: z.literal(PROTOCOL_VERSION),
  role: Role,
  outputId: Id.optional(),
  view: z.literal('lectern').optional(),
  appVersion: z.string(),
  lastSeq: z.number().optional(),
  resolvedId: z.string().optional().catch(undefined),
});
export type Welcome = { t: 'welcome'; v: 1; hubMs: number; seq: number; role: Role; appVersion: string };
export type Bye = { t: 'bye'; v: 1; reason: string };
```

`apps/hub/src/ws.ts:464-507`: `appVersion !== APP_VERSION` is `bye 'version'`; `role: 'operate'` needs an
operate session, else `bye 'forbidden'`; then `welcome`, the whole `live.state`, and a `health.summary`.
The driver sends `{ t: 'hello', v: 1, role: 'operate', appVersion }`, plus `resolvedId` on a reconnect
(below). After a `bye` the hub closes with code 4000 (`apps/hub/src/ws.ts:365-368`). Reasons the driver
tells apart: `version`, `forbidden`, `unauthorized` (the session ended; told on the socket's next message,
checked at most every 30 s: `apps/hub/src/ws.ts:338-348`); any other is a plain reconnect.

### `time.ping`, `time.pong`: the hub clock

`packages/protocol/src/index.ts:141-145`, `:221`, `:368-376`; answered at `apps/hub/src/ws.ts:508-509`:

```ts
export const TimePing = z.object({
  t: z.literal('time.ping'),
  v: z.literal(PROTOCOL_VERSION),
  c: z.number(),
});
export type TimePong = { t: 'time.pong'; v: 1; c: number; s: number };

export function estimateOffset(
  samples: { c: number; s: number; r: number }[],
): { offset: number; rtt: number } | null {
  if (!samples.length) return null;
  let best = samples[0]!;
  for (const x of samples) if (x.r - x.c < best.r - best.c) best = x;
  const rtt = best.r - best.c;
  return { offset: best.s + rtt / 2 - best.r, rtt };
}
```

The driver pings every 3 s and drops the socket after 9 s without a pong, the periods of ordo's own client
while live (`packages/client/src/hub.ts:84-85`). Pings also keep the session sliding.

### `live.state`: the snapshot

`packages/protocol/src/index.ts:222-230`:

```ts
export type LiveStateMsg = {
  t: 'live.state';
  v: 1;
  seq: number;
  /** `state.resolved` is left out when the socket said it holds the copy named by `resolvedId`. */
  state: LiveState;
  /** The id of the running service's resolved copy (SHA-256 of its bytes), while a service is live. */
  resolvedId?: string;
};
```

Sent after `welcome`, in answer to `live.resync`, and unasked to every socket when the operator PC hands
a service back (`live.adopt`, `apps/hub/src/live.ts:1311-1352`). **By name**: the hub tracks which frozen
playlist copy a socket holds (what its hello or last resync named, or what the hub last sent it) and
leaves `state.resolved` out for a socket that holds the live one (`frameFor`,
`apps/hub/src/ws.ts:425-432`). The driver keeps the last copy with its id, joins a by-name state to it,
and asks for the whole state when it does not hold the copy named.

### `live.delta`: one applied event

`packages/protocol/src/index.ts:231-240`; sent from `apps/hub/src/ws.ts:600-645`:

```ts
export type LiveDeltaMsg = {
  t: 'live.delta';
  v: 1;
  seq: number;
  fromSeq: number;
  event: LiveEvent /** id of the client command that produced it */;
  id?: string;
  /** A goLive's: the id of the copy `event.resolved` carries (SHA-256 of its bytes). */
  resolvedId?: string;
};
```

`id` is what `onChange` passes on as `byCommandId`. Forms in the source: the driver's own
(`seeker:<uuid>`); a bare ULID from the operator app; `'auto-advance'` when the hub advances a loop
(`apps/hub/src/live.ts:1434`); `'action:<id>'` from `POST /actions` (`apps/hub/src/routes.ts:569`);
absent for `POST /live/events` without an id and for the hub's own events. A delta carries the event
only, never the resulting cue list.

### `live.resync`: ask for the snapshot

`packages/protocol/src/index.ts:152-157`; `apps/hub/src/ws.ts:510-514`:

```ts
export const LiveResync = z.object({
  t: z.literal('live.resync'),
  v: z.literal(PROTOCOL_VERSION),
  /** The resolved copy the window holds (as `Hello.resolvedId`); absent: it holds none. */
  resolvedId: z.string().optional().catch(undefined),
});
```

The driver names the copy it holds, so the answer is small unless the playlist copy changed. It asks at
most once per 100 ms and ignores deltas until the answer arrives (as `packages/client/src/mirror.ts` and
`apps/operator/src/lib/liveCore.ts:278-288` do).

### `live.event` with `go`, and `live.ack`: put a cue on screen

`packages/protocol/src/index.ts:146-151`, `:241`; `packages/domain/src/live.ts:281-283`, `:297`:

```ts
export const LiveEventMsg = z.object({
  t: z.literal('live.event'),
  v: z.literal(PROTOCOL_VERSION),
  id: z.string(),
  event: LiveCommand,
});
export type LiveAck = { t: 'live.ack'; v: 1; id: string; seq?: number; rejected?: string };

/** Hub ms; clients derive it from a clock-offset estimate, so it need not be an integer. */
const at = z.number().finite().min(0).max(Number.MAX_SAFE_INTEGER);
/** Cue positions are small; the hub also rejects indices beyond the live cue list. */
const cueIndex = z.number().int().min(0).max(1_000_000);
  z.object({ k: z.literal('go'), cueIndex, at }).strict(),
```

The driver sends `{ t: 'live.event', v: 1, id: 'seeker:<uuid>', event: { k: 'go', cueIndex, at } }`.
Handling, `apps/hub/src/ws.ts:515-557`:

- The delta is broadcast inside `apply` and the ack follows from a promise: **delta first, then ack**.
- An id seen before is acknowledged with its first `seq` and not applied again (last 1000 ids,
  `apps/hub/src/ws.ts:31`).
- `rejected` carries the error text when the event could not be applied (for an operate `go`: a write
  that failed, `apps/hub/src/live.ts:1294-1300`).
- **`at`** is hub time, the moment every screen changes. The operator app uses its clock estimate plus 33
  ms (`GO_LEAD_MS`, `apps/operator/src/core/engine.ts:69`, `:661-664`), and so does the driver. There is
  no hard clock-sync requirement: `apps/hub/src/live.ts:231-233`, `:888-897` replace an `at` more than
  500 ms behind or 2 s ahead of the hub's clock with `now + 33`.
- **The comment on `cueIndex` is wrong**: nothing rejects an index beyond the cue list. The reducer
  returns the state unchanged for a missing cue (`packages/live-state/src/index.ts:512`) and the event
  still takes a sequence number and an ack. So after the ack the driver checks, in its own copy of the
  state, that the cue it meant is the one live, and sends once more if the list moved under the command.
- `go` is not a no-op on the cue that is already live: the slide layer gets a new time and a slide's own
  video restarts (`packages/live-state/src/index.ts:543-609`, `:694-724`). It also turns off Clear all
  and the logo. While the operator's "blank text" is on, a `go` moves the cursor and shows nothing.
- `blank()` sends `{ k: 'clear', layer: 'slide', at }`: the words go, the background and the cursor stay, and the
  next `go` shows words again. It is not "blank text", which would keep every later slide blank too.

### `health.summary`: the screens, once a second

`packages/protocol/src/index.ts:256`, `:111-116`, and the two fields read, `:21`, `:32`:

```ts
export type HealthSummary = { t: 'health.summary'; v: 1; outputs: Record<string, OutputHealthEntry> };
export type OutputHealthEntry = OutputHealth & {
  outputId: string;
  connected: boolean;
  lastSeen: number;
  name?: string;
};
  live: z.number().optional(),
  bus: z.enum(['hub', 'fallback']).optional(),
```

Built at `apps/hub/src/ws.ts:708-735` for every configured output, to operate sockets only, every
`healthIntervalMs` (1000, `apps/hub/src/config.ts:351`), at hello, and at once when an output's socket
closes (`apps/hub/src/ws.ts:277-280`). `connected` needs a socket and a report younger than 3.5 s
(`HEALTH_STALE_MS`, `apps/hub/src/ws.ts:27`). A window stamps the bus it follows on every report and
reports the cue of the state it has applied (`packages/client/src/link.ts:256-262`,
`apps/output/src/link-core.ts:3354`):

```ts
  sendHealth(h: OutputHealth): void {
    const health = { ...h, bus: this.bus === 'fallback' ? ('fallback' as const) : ('hub' as const) };
```

Between a window's hello and its first report the entry is `connected: true` with no `bus` and no `live`
(`EMPTY_HEALTH`, `apps/hub/src/ws.ts:96-104`, `:502-505`).

### `library.delta`: settings changes

`packages/protocol/src/index.ts:242-246`; operate sockets get the entity whole
(`apps/hub/src/library.ts:443`, `apps/hub/src/ws.ts:655-692`). The driver reads only
`{ kind: 'settings', id: 'outputs', entity: Output[] }`.

Other messages that reach an operate socket (`rtc.signal`, `preview`) are ignored.

## The live state, as far as it is read

`packages/domain/src/live.ts:240-246` and `:117-130`, `:160`, `:166`, `:171` (the cue fields the driver
keeps):

```ts
export type LiveState = {
  seq: number;
  mode: 'idle' | 'live';
  resolved?: ResolvedPlaylist;
  cues: Cue[];
  live?: number;
  armed?: number;
  …
export type Cue = {
  index: number;
  itemId: Id;
  itemIndex: number;
  kind: CueKind;
  label: string;
  presentationId?: Id;
  sectionId?: Id;
  sectionLabel?: string;
  sectionShort?: string;
  /** Index of this section occurrence within the arrangement (a repeated chorus has distinct indices). */
  arrangementPos?: number;
  slideId?: Id;
  …
  autoAdvanceMs?: number;
  hidden?: boolean;
  skipped?: true;
```

plus `onEnd` (`:150`). `live` is the cursor: the cue the operator last made live, undefined before the
first GO. It is not "what the audience sees": after Clear slide, Clear all or blank text the cursor stays;
when a timer or action cue is live the previous slide stays on screen. The driver follows the cursor.

`state.resolved` is the frozen copy of the playlist (`ResolvedPlaylist`,
`packages/domain/src/live.ts:63-112`): `playlist.items[]` (`PlaylistItem`,
`packages/domain/src/schemas.ts:1397-1437`), `presentations[id].sections[].slides[]` (`Section`
`:1145-1155`, `Slide` `:1088-1143`), `media[id].name`. Of a slide the driver reads `objects[]` of
`type: 'text'` with `text` and `box { x, y, h }` (`TextObject` `:591-613`, `Box` `:75-82`), `notes`,
and, for a slide with no text of its own, `scripture.text`, then `imported.textBoxes[].text` when
`imported.textAligned`, then `pptx.artText` (the order of ordo's stage display,
`apps/stage/src/model.ts:274-282`, and `importedText`, `packages/domain/src/cues.ts:459-481`). A song's
automatic title slide is already in the copy as a section (`packages/domain/src/goLive.ts:315`).

**Cue numbers are global and not stable.** `expandCues` (`packages/domain/src/cues.ts:56-194`) flattens
the playlist: one slide cue per slide of each presentation item in arrangement order (repeats included,
hidden slides included and flagged), one cue per media, timer or action item. Four operator events edit
the frozen copy and rebuild the list mid-service (`packages/live-state/src/index.ts:314-497`):
`item.skip`, `item.arrange` (cue numbers after that item shift; `live` and `armed` are remapped),
`item.hideSlides`, `slide.editText`; and a `go` into a skipped item unskips it (`:514-531`). So:

- A **deck** is a playlist item (`DeckRef.id` is the item's id), its slides are the item's slide cues in
  order, and a slide's stable identity is its `slideId` plus which repeat of it this is.
- `goTo` maps (item id, slide identity) to the cue number in the list of that moment.

## The cursor reducer

A delta does not say where the cursor ends up, so a client either runs ordo's reducer or asks. `ordo.ts`
ports only what moves the cursor (`reduceCursor`), from `packages/live-state/src/index.ts` and
`packages/domain/src/cues.ts`:

| Event                                                                                                                                         | Ported from                                                                                                                 | In the driver                                                               |
| --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `go`                                                                                                                                          | `goTo`, `index.ts:509-549`                                                                                                  | cursor to the cue; `armed` to the next shown cue, kept inside a loop item   |
| `select`                                                                                                                                      | `index.ts:82-84`                                                                                                            | `armed` only                                                                |
| `next`, `prev`                                                                                                                                | `index.ts:87-110`; `nextManualCue` `:272-282`; `prevManualCue` `:290-312`; `nextShownCue`, `prevShownCue` `cues.ts:378-389` | hidden slides and skipped items stepped over; a loop item is one step       |
| `nextItem`, `prevItem`                                                                                                                        | `index.ts:111-131`                                                                                                          | first shown cue of the item                                                 |
| `goToSection`                                                                                                                                 | `index.ts:132-137`; `sectionsOfItem` `cues.ts:417-438`                                                                      | first slide of the section that is not hidden                               |
| `endService`                                                                                                                                  | `index.ts:67-81`                                                                                                            | idle, no cues                                                               |
| `media.ended`                                                                                                                                 | `index.ts:156-173`                                                                                                          | asked of the hub when the live cue's clip is set to `advance`; else nothing |
| `clear`, `blankText`, `logo`, `lowerThird`, `media.*`, `audio.*`, `timer.*`, `message.*`, `prerender.*`                                       | `index.ts:138-245`                                                                                                          | sequence number only                                                        |
| `goLive`, `item.skip`, `item.arrange`, `item.hideSlides`, `slide.editText`, a `go` into a skipped item, any unknown event, a gap in `fromSeq` |                                                                                                                             | **asked of the hub** (`live.resync`)                                        |

Every event takes a sequence number, even one that changes nothing (`index.ts:59-60`).

ordo changes `APP_VERSION` whenever its reducer changes meaning
(`packages/protocol/src/version.test.ts:136-154` fingerprints the shared sources). The port is trusted only for the version it was read
from (`REDUCER_PORTED_FROM = '0.16.0'`); against any other hub the driver asks for the state after every
delta, which is always right and costs one small by-name state. Re-check the table, then move the
constant.

## Who is in charge

Facts from the source:

- An operator PC whose hub socket is down for 5 s while a service is live becomes the authority: it
  reduces events itself and its windows follow it over a local "fallback bus"
  (`apps/operator/src/lib/liveCore.ts:390-397`, `:322-334`).
- A service the PC started without the hub, or one too large to hand back, is **held**: its windows ignore
  the hub until End service (`packages/client/src/link.ts:122-138`, `liveCore.ts:452-460`, `:558-571`).
- When the hub is back the PC compares sequence numbers (`liveCore.ts:497-510`): the hub behind, it hands
  its state over (`live.adopt`); the hub level or ahead, **it takes the hub's state**.
- The hub accepts commands throughout, and every event raises its sequence number.

So a command sent to the hub while the PC is in charge can make the room jump to the hub's slide when the
two meet again. ordo says the same of phone remotes (`docs/design/28-mobile.md:1454`). The hub does not
tell clients who the authority is; the only signal an operate socket gets is `health.summary`. `goTo`
therefore sends only while all of this holds, and otherwise throws `OrdoNotAuthoritativeError`:

1. The socket is up and a `health.summary` arrived within 2.5 s.
2. At least one connected **audience** output (`kind: 'output'`) reports `bus: 'hub'`.
3. No connected output of any kind reports `bus: 'fallback'`, or has not reported a bus yet.
4. No connected audience output has reported another `live` than the hub's for longer than 3 s after the
   hub's cursor last changed (a held window left behind by its PC reports `bus: 'hub'`: `link.ts:257`
   maps every bus but `fallback` to `hub`).
5. 1 to 4 have held without a break for 3 s; a missed report, or an audience output that stops
   following the hub, starts the count again.

What the rule cannot see: see [not confirmed](#not-confirmed), items 1 and 2.

## What a real hub confirmed

Hubs started from the source at f0fdf44 (`node --import tsx src/main.ts` in `apps/hub`, a fresh
`ORDO_DATA`, `ORDO_DEV_PIN`), seeded through `POST /import/songselect`, `POST /presentations`,
`POST /media`, `POST /playlists` and `POST /live/events { goLive }`. Screens were the hub's own output
and stage apps, built from the same source and run in headless Chrome.

- `test/live/ordo.live.test.ts` passes (7 tests) against a single-process hub and against the production
  layout (supervisor, library and live processes), each with a real output window, and against a hub
  without screens when the test plays one (`SEEKER_ORDO_STANDIN_SCREEN=1`). On a hub with no screen at all
  the driver refuses to send, and the test fails saying so.
- Shapes: `/auth/me`, the two `Set-Cookie` lines, `welcome`, `live.state` whole and by name, `live.delta`
  (plain and goLive), `live.ack`, `time.pong`, `health.summary` with and without a reporting window,
  `bye 'version'`, `bye 'unauthorized'`, `bye 'rate-limited'`, HTTP 403 for a foreign `Origin`, 401
  `wrong_pin`.
- `go`: delta before ack; a repeated id acknowledged with the first `seq` and not applied; an `at` of 5
  replaced by the hub; a `go` to cue 99 of 3 acknowledged with a new `seq` and no effect; an event with an
  extra key dropped without an answer.
- The cursor port: 10,200 random operator events (navigation, `select`, clears, `media.ended`, and the
  four playlist edits) on four playlists (songs, a picture set to hold, to black and to advance, a timer,
  an action, hidden slides, a repeated chorus, a loop); after every event the driver's deck and index
  equalled `GET /live`. `RECORDED` and `RECORDED_LOOP` in `ordo.test.ts` are transcripts of the same hub.
  Tried separately: `media.ended` on a live clip set to advance (the hub advanced, the driver followed),
  and `screenText()` against the deck text of every slide of a song.
- The authority rule, with the real operator app driving the windows it opened:
  - the PC forced into authority while the hub stayed reachable: the driver stood down 0.4 s later, on
    the stage window's report of `bus: 'fallback'`; the audience window's followed 1 s after; two Next
    presses on the PC left the hub's state untouched while both windows showed the PC's cue; `goTo` threw
    `OrdoNotAuthoritativeError`; after the hand-back the driver received the unasked state (`onChange`
    without a command id) and sent again 4.8 s later;
  - the PC cut off from the hub (the driver still connected): the driver stood down 0.2 s after the cut,
    the PC took over 5.06 s after it;
  - the hazard itself: three `go` commands sent straight to the hub while the PC was in charge, and on
    reconnection the room jumped from the PC's cue 2 to the hub's cue 0.
- A real window reported a new cue 0.27 to 0.98 s after the hub applied it (25 changes); 50 commands at
  400 ms intervals never tripped rule 4.
- Session ended by the hub (operate PIN saved again): the socket was told 27 s later, the driver signed in
  once and carried on. Operate PIN changed: the old PIN was sent once (one `wrong PIN` line in the hub's
  log) and never again. Hub killed and restarted on the same data: reconnected, stood down while the
  window had not reported yet, sent again 3 s after it had. Library process frozen: `goTo` kept working;
  live process killed with the library still frozen: reconnected without signing in.

## Not confirmed

1. **The first seconds of a takeover.** Between the PC becoming the authority and a window's next report
   reaching the driver (up to about 2 s: one report, one summary) the rule still passes. A `go` sent then
   is applied by the hub, and a window on the fallback bus that sees a hub delta at its own sequence
   number leaves the bus for the hub (`packages/client/src/link.ts:131-138`). Read in the source, not
   reproduced. It needs the PC's socket to fail while its windows' sockets stay up; when the PC loses its
   network the windows drop first and the driver stands down at once.
2. **Screens on other machines.** If an audience output on another computer (a stream PC) stays on the
   hub while the venue PC, cut off, runs the room, rules 2 to 4 pass and the driver would send. Not
   reproduced. The hub has no field that says which computer a window is on.
3. **No compare-and-set.** A `go` cannot say "only if the cursor is still where I saw it". The driver's
   absolute `go` and a person's relative Next can cross and land one slide further than either meant.
4. **503 `library_unavailable`** for sign-in while the library process is down is the integration
   brief's reading of `apps/hub/src/proxy.ts:107`; a frozen library process gave no answer at all.
5. **Sending over HTTPS and a reverse proxy.** Signing in and reading the state work (0.32.0, 26 December 2026);
   no slide has been sent that way.
6. **Sizes.** The frozen copy may be up to 32 MiB (`SIZE_BUDGETS.goLiveMax`,
   `packages/domain/src/size.ts:59`, from the brief); the largest state tried was 14 kB.
7. **`ORDO_LIVE_BYREF=off`** (every state whole, no `resolvedId`): handled in code, not run.
8. **Text of tables and charts** (`extraText`, `packages/domain/src/m9-readers.ts`) is not read; such a
   slide has empty `text`. Automatic verse numbers and bullets (`readableText`) are not added.
9. **A loop's auto-advance** (`'auto-advance'` deltas) was not observed live: the loop tried had one-hour
   slides so that recordings stayed deterministic. The event is an ordinary `go`.
10. **ordo versions other than 0.16.0 and 0.32.0.** `test/live/ordo.live.test.ts` passes (8 tests, blanking among
    them) against a hub built from `a751a6c`, version 0.32.0, with a real output window. The takeover cases above
    were tried on 0.16.0 only.
11. **Pictures of slides** (`GET /files/:hash`): read in the source only, see above.
