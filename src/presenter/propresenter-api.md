# ProPresenter Network API: what the presenter driver relies on

Reference for `propresenter.ts`. Everything below was fetched and read on **2026-12-24**. Quotes are verbatim;
`…` marks omitted siblings. Where the published specification is silent, this file says so and states what
the driver does instead of guessing in silence.

## Sources

| What                                                               | Where                                                                                                         | Notes                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenAPI document (authoritative)                                   | <https://openapi.propresenter.com/swagger.json>                                                               | Loaded by the Swagger UI at <https://openapi.propresenter.com/> as a script: the body is `var openapi_spec = {…}`, not bare JSON. OpenAPI 3.0.2, `info.version` "1.0", 231 operations. `Last-Modified: Wed, 25 Jun 2025 12:39:55 GMT`, 323,905 bytes, SHA-256 `073e12d4ca6fd25e47453780d7b260603320c6196c965a6c7dd37f1b259a1312`. |
| Renewed Vision support: "Connecting to ProPresenter Control"       | <https://support.renewedvision.com/hc/en-us/articles/6024791423763-Connecting-to-ProPresenter-Control>        | Updated 2026-10-14. How to enable the network and find the port.                                                                                                                                                                                                                                                                  |
| Renewed Vision support: "TCP/IP Connections with ProPresenter API" | <https://support.renewedvision.com/hc/en-us/articles/31606866768147-TCP-IP-Connections-with-ProPresenter-API> | Updated 2025-02-06. Where the in-app documentation is; the `chunked` option.                                                                                                                                                                                                                                                      |
| Renewed Vision support: "Network Link"                             | <https://support.renewedvision.com/hc/en-us/articles/4412193892627-Network-Link>                              | Updated 2026-10-14. Names the "Enable Network" setting.                                                                                                                                                                                                                                                                           |
| Renewed Vision release notes                                       | <https://renewedvision.com/propresenter/download>                                                             | All 18 pages of past versions (`?8b5f5d8d_page=2` to `18`). Current release 22.1 (2026-12-01), beta 22.2 (2026-12-22).                                                                                                                                                                                                            |

Not reachable: `learn.renewedvision.com` (the user guide) did not resolve from the build environment, and
`https://renewedvision.com/propresenter/api/` now redirects to the home page.

The published document is eighteen months older than the current application. The copy that matches an
installed ProPresenter is the one behind the "API Documentation" button described below; check that one
when a field here looks wrong.

## Enabling the API, and the port

Support, "Connecting to ProPresenter Control" (for "version 7.9.1 and above"):

> navigate to the Network Tab of ProPresenter Settings by going to the ProPresenter menu in the top left,
> hovering on Settings and choose Network. Once there, click on the toggle to enable the network and ensure
> you can obtain the IP Address and Port Number. The IP Address and Port Number on your machine will be
> different, but on the computer that we used as our example, the IP Address would be 192.168.1.3 and the
> Port Number would be 1025.

Support, "TCP/IP Connections with ProPresenter API":

> To access the basic API Documentation, you can go to the network tab of ProPresenter Settings and clicking
> the "API Documentation" button at the bottom.

OpenAPI document, `servers`:

```json
{
  "url": "http://localhost:{port}/",
  "description": "ProPresenter Application",
  "variables": {
    "port": { "default": "50001", "description": "Port set in ProPresenter's Network Preferences" }
  }
}
```

So: **ProPresenter > Settings > Network, turn on "Enable Network", read the port there.** The driver defaults
to 50001 because that is the document's default, but Renewed Vision's own example machine shows 1025: the
port must come from the Network tab. The document defines no authentication (no `security`, no
`securitySchemes`), so the driver sends none. For Macs, the Network Link article adds that "Local Network"
must be allowed for ProPresenter under the Mac's Settings > Privacy & Security.

Every request the driver makes is a `GET`, including the one that changes the slide.

Every request also carries `Connection: close`. That is the driver's choice, not something the document asks
for. Node's `fetch` keeps connections open and reuses them, and a request sent on a connection the server has
just closed fails outright. Measured on Node 22.24.0 against a test server that closes idle connections after
20 ms, with a request every 20 ms or so (the worst case): 35 of 400 requests failed with `ECONNRESET` when
connections were reused, none of 400 with one connection per request. How long ProPresenter keeps an idle
connection is not documented, a trigger lost that way is a missed slide, and a connection per request costs
next to nothing on the same machine.

## Endpoints the driver uses

### `GET /version`: `connect()`

> Note that this endpoint is not versioned, and will always reside at `/version` regardless of the current
> API version. The structure of this response may change, but the fields described below will always exist in
> their current form, maintaining backward compatibility.

`200` schema (`#/paths/~1version/get/responses/200`):

```json
{ "type": "object",
  "required": ["name", "platform", "os_version", "host_description", "api_version"],
  "properties": {
    "name": { "type": "string", "description": "Human-readable name representing the machine", "example": "Main sanctuary Pro7 machine" },
    "platform": { "type": "string", "enum": ["win", "mac", "unknown"], … },
    "os_version": { "type": "string", "description": "Version of the operating system.", "example": "10.0.19043" },
    "host_description": { "type": "string", "description": "Description of the host machine", "example": "ProPresenter 7.8.1" },
    "api_version": { "type": "string", "description": "Version of the API supported by this machine", "example": "v1" } } }
```

`404`, shared by every endpoint below: "The receiving machine does not have Network enabled or the requested
path was not found."

The driver reports `host_description` and `name` ("ProPresenter 7.8.1 on Main sanctuary Pro7 machine"). An
answer with neither `host_description` nor `api_version` is treated as another program on the port.

### `GET /v1/presentation/active`: `activeDeck()`

"Requests the details of the currently active presentation." `200` schema:

```json
{
  "type": "object",
  "properties": { "presentation": { "$ref": "…/v1/presentation/{uuid}/get/responses/200/…/schema" } }
}
```

and the schema it points to, with the reference inside `id` resolved:

```json
{ "type": "object",
  "required": ["groups", "name", "has_timeline", "current_location", "destination"],
  "properties": {
    "id": { "allOf": [ { "type": "object", "required": ["uuid", "name", "index"],
                        "properties": { "uuid": { "type": "string", "description": "The UUID of the item", … },
                                        "name": { "type": "string", "description": "The user-defined name of the item", … },
                                        "index": { "type": "integer", "description": "The index of the item", … } } } ],
            "example": { "uuid": "942C3FC3-C4B2-44F7-A55D-4CC913BB8A5D", "name": "Amazing Grace", "index": 2 } },
    "groups": { "type": "array", "items": { "type": "object", "required": ["name", "color", "slides"],
      "properties": {
        "name": { "type": "string", "example": "Verse 1" },
        "color": { … },
        "slides": { "type": "array", "items": { "type": "object",
          "required": ["enabled", "notes", "text", "image", "label", "color"],
          "properties": {
            "enabled": { "type": "boolean", "description": "Is this slide enabled" },
            "notes": { "type": "string", "description": "Notes to be showed along with the slide", "example": "" },
            "text": { "type": "string", "description": "Slide text", "example": "Amazing Grace\nHow sweet the sound" },
            "label": { "type": "string", "description": "The label for the slide", "example": "Acoustic" },
            "color": { … }, "size": { … } } } } } } },
    "has_timeline": { … }, "presentation_path": { … }, "destination": { "enum": ["presentation", "announcements"], … },
    "has_timeline_items": { … } } }
```

Mapping: `ref.id` = `id.uuid`, `ref.name` and `title` = `id.name`, one `DeckSlide` per entry of every
`groups[].slides[]` in the order returned, `label` = the group's `name`, `text`, `enabled`, and `notes` when
not blank. The slide's own `label` ("Acoustic") is not used. `index` counts from 0 across all groups.

### `GET /v1/presentation/slide_index`: `currentIndex()`, `activeDeck()`, `watchSlideIndex()`

"Requests the index of the current slide/cue within the currently active presentation." `200` schema, with
the reference it contains resolved:

```json
{ "type": "object", "properties": { "presentation_index": {
    "type": "object", "nullable": true, "required": ["index", "presentation_id"],
    "properties": {
      "index": { "type": "integer" },
      "presentation_id": { "allOf": [ { …the same uuid / name / index object as `id` above… } ],
                           "example": { "uuid": "3C39C433-5C18-4F51-B357-55BB870227C4", "name": "Amazing Grace", "index": 2 } } } } } }
```

This is the endpoint that reports the presentation UUID together with the slide index. The driver returns
`index` when `presentation_id.uuid` equals the deck's id ignoring case, and null otherwise, including when
`presentation_index` is null and when the read fails.

### `GET /v1/presentation/{uuid}/{index}/trigger`: `goTo()`

"Triggers the specified cue of the specified presentation." Only `get` is defined for this path. Parameters
and responses, references resolved:

```json
[
  {
    "in": "path",
    "required": true,
    "name": "uuid",
    "description": "The UUID of the presentation to look up.",
    "schema": { "type": "string" },
    "example": "3C39C433-5C18-4F51-B357-55BB870227C4"
  },
  {
    "in": "path",
    "required": true,
    "name": "index",
    "description": "The index of the cue to use. Respects the selected arrangement of cues.",
    "schema": { "type": "integer" },
    "example": 0
  }
]
```

```json
{
  "204": { "description": "The request was processed successfully. There is no response body." },
  "404": {
    "description": "The receiving machine does not have Network enabled or the requested path was not found."
  }
}
```

The driver accepts any 2xx and throws on anything else with the status in the message.

### `GET /v1/status/slide`: `screenText()`

"Requests the current/next slide text and image UUIDs." `200` schema (`current` is declared by reference to
`next`), and the document's example:

```json
{
  "type": "object",
  "properties": {
    "current": { "$ref": "…/properties/next" },
    "next": {
      "type": "object",
      "required": ["text", "notes", "uuid"],
      "properties": {
        "text": { "type": "string", "description": "The text of the slide." },
        "notes": { "type": "string", "description": "Any notes associated with the slide." },
        "uuid": {
          "type": "string",
          "description": "The UUID of the slide, used when requesting slide images."
        }
      }
    }
  }
}
```

```json
{
  "current": {
    "text": "Amazing Grace, how sweet the sound\nThat saved a wretch like me.",
    "notes": "Start quiet, leave open",
    "uuid": "1C43092A-B254-45F0-8F8A-9A8FEE26F4DE"
  },
  "next": {
    "text": "I once was lost, but now I'm found\nWas blind, but now I see.",
    "notes": "Build from last chord",
    "uuid": "242BAEBB-FAC5-4B7B-A19D-F4C09A66D711"
  }
}
```

It has **no index**, so it cannot say which slide of which presentation is live (the old Python client read
`current.index` from it and always got nothing). That is exactly why the driver asks it: `current.text` is the
one statement about the screen that does not depend on how slides are counted. `screenText()` returns it, or
null when it is blank, absent or the read fails. Seeker compares it with the words of the slide it believes
is showing (`src/core/screen.ts`), once for every slide that comes up, whoever put it there. If the words
plainly belong to another slide of the deck, the numbering here is not ProPresenter's (open points 2 and 3
below): Seeker says so and stops changing slides itself. Slides in `/v1/presentation/active` carry no UUID in
the document, so the `uuid` here cannot be matched to a slide of the deck; the comparison is by words.

### `?chunked=true`: `watchSlideIndex()`

Query parameter `chunked` (`#/paths/~1v1~1looks/get/parameters/0`), type boolean:

> Turns this request into a streaming chunked response. Each chunk returned by the endpoint
> is equal to the standard response. Each time the data updates, a chunk will be sent, until
> the connection is closed.
>
> Most browsers can only handle 5-6 open connections per page. If more connections than
> this are required, use the [/v1/status/updates](#/Status/statusUpdatesGet) endpoint, which functions as an
> aggregator allowing the data from multiple endpoints to be consolidated into one.

45 `GET` operations declare it, among them `/v1/presentation/slide_index`, `/v1/presentation/active`,
`/v1/presentation/focused`, `/v1/status/slide`, `/v1/status/layers`, `/v1/playlist/active` and the timer
endpoints. All but four also take `sse`, which switches the stream to the server-sent-event format; the
driver does not send it.

The watcher uses `GET /v1/presentation/slide_index?chunked=true`. It does not use the aggregator,
`POST /v1/status/updates`, which takes a JSON array of endpoint names (the document's example is
`["status/slide"]`; `presentation/slide_index` is on its list of permitted names) and wraps each update as
`{ "url": …, "data": … }`. Its response is the only place a separator is documented:

> Each update is separated by a CRLF pair, so a section of data followed by a CR-LF-CR-LF sequence is one
> update.

One fact about the client side, measured on Node 22.24.0 rather than read anywhere: `fetch` ends a response
whose body stays silent for 300 seconds (`UND_ERR_BODY_TIMEOUT`). A slide can stay up longer than that, so
the watcher treats it as a routine reconnect.

### `GET /v1/clear/layer/{layer}`: `blank()`

> Clears the specified layer (audio, props, messages, announcements, slide, media, video_input).

The driver clears `slide` and leaves `media`, where a background runs. `204` on success. The layer belongs to the
screen and not to a presentation, so the driver first asks what is up and clears nothing when it is another
presentation. Never tried on a real ProPresenter: a background that is part of the slide itself may go with it.

## Checked and not used

- `GET /v1/presentation/active/next/trigger` and the other `next`/`previous` triggers exist (`204`), but they
  are relative, so repeating one after a crash would skip a slide.
- `GET /v1/status/layers` (`{ "slide": true, … }`: "`true` if the layer is currently active") would tell
  whether a slide is showing at all. The driver does not ask it.

## What the specification leaves open

1. **Nothing active.** `GET /v1/presentation/active` documents only `200` and the generic `404`. The wrapper
   object has no `required` list and `presentation` is not marked nullable, while the sibling
   `presentation_index` is `nullable: true`. _Driver:_ `presentation` null or absent, or an empty body, means
   no active presentation (`null`); any non-2xx status is an error.
2. **Disabled slides.** The only statement is `enabled`: "Is this slide enabled". Whether a disabled slide
   takes an index is not said. _Driver:_ every slide returned takes an index, as the Python client assumed.
   If ProPresenter does not count them, every slide after a disabled one is off by one.
3. **Arrangements.** The index "Respects the selected arrangement of cues", but nothing says whether `groups`
   comes back in arrangement order, and the presentation schema has no arrangement fields. _Driver:_ numbers
   slides in the order returned. **If ProPresenter returns groups in stored order while a different
   arrangement is selected (a repeated chorus, a reordered song), the deck's indices will not match what the
   trigger and slide-index endpoints mean.** This is the largest unverified risk in the driver. Until it is
   settled on a real machine, trust the numbering only for presentations shown in their stored order. What
   stands between this risk and a wrong slide in a service is the comparison of words described under
   `GET /v1/status/slide` above: it catches a numbering that is off on the first slide where it matters, and
   it runs while Seeker is only watching.
4. **Counting from 0.** Never stated. Implied by the index's `"example": 0` and by the cue index of the
   playlist thumbnail endpoint: "For media playlist items pass 0 here." _Driver:_ counts from 0.
5. **Which UUID.** `id.uuid` is "The UUID of the item"; the trigger wants "The UUID of the presentation".
   Playlist items carry a separate `presentation_info.presentation_uuid` and `target_uuid`, so an item UUID
   and a presentation UUID can differ. That `presentation.id.uuid` and `presentation_index.presentation_id.uuid`
   are always the presentation's own UUID is not stated. _Driver:_ uses `presentation.id.uuid` for both.
6. **What `slide_index` says when no slide shows.** After Clear, before the first trigger, or while only an
   announcement runs: not described beyond `nullable: true`. _Driver:_ null means "unknown", never "slide 0".
7. **Framing and first message of a `chunked` stream.** For a single endpoint the separator between chunks is
   not given, and an initial chunk on connect is not promised ("Each time the data updates, a chunk will be
   sent"). _Driver:_ finds objects by their braces, whatever separates them; puts no deadline on the first
   byte; expects callers to keep polling `currentIndex()`.
8. **Trigger failures.** Only `204` and `404` are documented. What an index past the end, or a disabled
   slide, returns is not. _Driver:_ any non-2xx is an error.
9. **Inconsistencies inside the document**, which is why the driver reads leniently: the presentation's
   `required` lists `name` and `current_location`, neither of which is a defined property; a slide's
   `required` lists `image`, also undefined; `has_timeline_items` has type `"bool"`; the `chunked` parameter
   carries its `default` outside `schema`; the aggregator's list names `presentation/current`, which is not a
   path (its link goes to `/v1/presentation/active`).
10. **The port.** 50001 is the document's default; the support article shows 1025 and says machines differ.
11. **Repeating a trigger.** Whether triggering the slide that is already on screen does nothing, or replays
    its transition, media and timers, is not said. _Driver:_ sends whatever it is asked; it relies on the
    caller's guard, which refuses a slide that is already current.

## Release notes that bear on these endpoints

From <https://renewedvision.com/propresenter/download>. They show which builds misbehave.

| Version   | Date       | Platform | Note                                                                                                                                                                                                          |
| --------- | ---------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 7.9       | 2022-04-06 | both     | "ProPresenter API lets you create custom apps, tools and workflows for ProPresenter." (the API's first release)                                                                                               |
| 7.10.2    | 2022-10-20 | macOS    | "Fixes an issue where certain API requests were returning the incorrect UUIDs."                                                                                                                               |
| 7.13.1    | 2023-06-08 | Windows  | "Fixes an issue where using the API command to trigger a slide in a focused Presentation in a Playlist was returning a 404 error."                                                                            |
| 7.15      | 2023-11-21 | macOS    | "Fixes an issue where the API request for GET v1/presentation/active would show that all slides were enabled in the response, even if there were disabled slides."                                            |
| 17        | 2024-07-30 | Windows  | "Fixes an issue where requesting the slide index of a slide which is part of an arrangement for a presentation within a playlist using GET/v1/presentation/slide_index would provide the incorrect response." |
| 18.2      | 2025-01-23 | Windows  | "Fixes an issue where the API call for GET /v1/presentation/{uuid}/{index}/trigger would return a 404."                                                                                                       |
| 18.4      | 2025-04-02 | macOS    | "Fixes an issue where the Network API in ProPresenter would sometimes not work without disabling and reenabling the network settings."                                                                        |
| 20        | 2025-07-30 | both     | "Fixes some issues with API chunked responses not always working correctly."                                                                                                                                  |
| 21        | 2025-11-18 | macOS    | "Fixes issue where the port number was not staying set in Network Settings."                                                                                                                                  |
| 22.2 beta | 2026-12-22 | macOS    | "Fixes two API issues: a slide trigger lag when a client subscribed to /v1/presentation/active, and PUT /v1/playlist ignoring arrangement directives."                                                        |
| 22.2 beta | 2026-12-22 | Windows  | "Fixes two API issues: /v1/presentation/slide_index returning null after an audience look change, and PUT /v1/playlist ignoring arrangement directives."                                                      |

Each note names the build that fixed a fault, not the build that introduced it. Read together they say that
an older build may answer 404 to the trigger this driver depends on (Windows, fixed in 18.2), report every
slide as enabled (macOS, fixed in 7.15), or stream chunked responses unreliably (fixed in 20). The two
faults fixed in the 22.2 beta may be present in 22.1, the current release: a subscription to
`/v1/presentation/active` delaying slide triggers on macOS (the watcher subscribes to `slide_index` only),
and `slide_index` wrongly reporting null on Windows after an audience look change, which the driver passes
on as "unknown".

## Unofficial observations (not relied on)

Read on 2026-12-24 to judge the open points; none of it is Renewed Vision's word, and no code depends on it.
Source: the Bitfocus Companion module,
<https://raw.githubusercontent.com/bitfocus/companion-module-renewedvision-propresenter-api/main/src/main.ts>,
and the npm package `renewedvision-propresenter` 7.7.3 it is built on.

- Its comments say "ProPresenter can return a null presentation when no presentation is active" and the same
  for `presentation_index`. This agrees with point 1.
- It does **not** trust `groups` to be in arrangement order. It rebuilds the order from fields the published
  document does not have (`groups[].uuid`, `arrangements[].groups`, `current_arrangement`, and
  `playlist_item.presentation_info.arrangement_uuid` from `/v1/playlist/active`), and notes that from 21.4 the
  slide-index update carries `total_cues` and `remaining_cues`. This is the reason point 3 is flagged so
  strongly.
- It reads the aggregated stream by splitting on `\r\n\r\n`, as the document describes.

## What the Python client assumed, and what the specification says

| Topic                                      | Python client (`propresenter_client.py`, now only in git history)      | Specification                                                                                                                                     |
| ------------------------------------------ | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Slide on screen                            | `GET /v1/status/slide`, reading `current.index`                        | That response has no `index` (only `text`, `notes`, `uuid`), so the client always got `None`. The index is in `GET /v1/presentation/slide_index`. |
| `current_index` of the active presentation | `presentation.presentation_index`, default 0                           | No such field in the presentation. `presentation_index` is the top-level key of the slide-index response. The client always reported 0.           |
| No active presentation                     | Treated any non-2xx as "none"; `data.get("presentation", data)`        | Not specified. A `{"presentation": null}` answer, the likeliest form, made the client call `.get` on `None` and crash.                            |
| Response wrapper                           | Accepted the presentation with or without a `presentation` wrapper     | `/v1/presentation/active` wraps it; only `/v1/presentation/{uuid}` returns it bare.                                                               |
| Trigger                                    | `GET /v1/presentation/{uuid}/{index}/trigger`, any 2xx is success      | Confirmed: `GET`, `204` with no body.                                                                                                             |
| Relative trigger                           | `GET /v1/presentation/active/next/trigger` when no UUID was configured | Exists, but the new driver never triggers relatively.                                                                                             |
| Disabled slides                            | Dropped from the list, still counted in the index                      | Counting is not specified. The new driver keeps them, marked `enabled: false`, and counts them.                                                   |
| Notes and labels                           | Not read                                                               | `notes` and `label` exist on every slide; the driver passes `notes` on.                                                                           |
| Health check                               | `GET /version`, status only                                            | Confirmed; the body also names the product, the machine and the API version.                                                                      |
| Port                                       | 50001                                                                  | The document's default; real machines differ.                                                                                                     |
| Push updates                               | None; polled every `drift_poll_interval_s`                             | `?chunked=true` on 45 endpoints, including the slide index.                                                                                       |
| `ws_password`                              | A configuration key                                                    | The HTTP API defines no authentication.                                                                                                           |
| Failures                                   | Logged and turned into `False` / `None`                                | The new driver throws with the request and status, except in the polled `currentIndex()`.                                                         |

## Settling the open points on a real ProPresenter

None of the open points could be tested here: there was no ProPresenter to talk to. Five minutes with one
settles them (the last command moves the live slide):

```sh
P=http://127.0.0.1:50001                       # the port from Settings > Network
curl -s $P/version
curl -s $P/v1/presentation/active              # 1: with nothing triggered since launch
curl -s $P/v1/presentation/slide_index         # 6: after Clear; 2: on the slide after a disabled one
curl -sN --max-time 20 "$P/v1/presentation/slide_index?chunked=true" | od -c   # 7: separator, first chunk
curl -s -o /dev/null -w '%{http_code}\n' $P/v1/presentation/UUID/3/trigger     # 2, 3, 8: which slide appears?
```

For point 3, select an arrangement that repeats a group, trigger the repeat by hand, and compare the reported
`index` with the position of that slide in the `groups` of `/v1/presentation/active`.
