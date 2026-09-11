# GPT-Live-1 in the API — Research Briefing

*Research date: 2026-09-11 (the API shipped 2026-09-10). Four-agent web research pass over the official Live API docs (guides + WebSocket reference + `openai-python`/`openai-node` SDK sources), pricing/limits, and launch-day coverage, with the load-bearing pages re-read firsthand. Confidence is marked CONFIRMED (verbatim from an official page or SDK source) / REPORTED (press or secondary) / ANECDOTE / UNCONFIRMED. Companion docs: [gpt-live-pivot.md](../design/gpt-live-pivot.md) (whose Part VI upgrade plan this briefing revises), [openai-realtime-and-gpt-live.md](openai-realtime-and-gpt-live.md) (the July launch briefing), [gemini-3-5-transcribe.md](gemini-3-5-transcribe.md).*

**The question:** the July pivot bet that the day gpt-live's API shipped, Seeker would "point and flip" — `openai.model: gpt-live-…`, `turn_mode: full_duplex` — and the model would "push `trigger_presentation_slide` whenever its per-frame decision says so." Does the API that shipped deliver that?

**The answer, up front:** the primitive is real but it is shaped differently than the pivot assumed, and the seam is in the wrong place. GPT-Live-1 is a full-duplex voice **frontend** that (1) always produces speech, (2) **never emits function calls itself**, and (3) makes exactly one act-anytime decision — *to delegate* — after which a **backend Responses model** (text-only, fed transcript context) selects the tool and Seeker executes it. It runs on a new surface (`wss://api.openai.com/v1/live/sessions`) with a new event vocabulary, so `turn_mode: full_duplex` on `openai_session.py` cannot be a flag: it needs a new `RealtimeBrain` implementation. The good news is that the shape it *does* have is Seeker's own architecture — an audio-native listen-anytime boundary sensor in front, a text decision brain holding the manuscript behind it, with the client able to tick that brain on its own clock too — at a flat $0.05/min. Separately, **`gpt-live-transcribe`** (July 28, not new) is a drop-in upgrade for today's conductor transcription slot with lyric keyword biasing.

---

## Part A — What shipped (CONFIRMED unless marked)

- [Changelog, Sep 10](https://developers.openai.com/api/docs/changelog): *"GPT-Live 1 is now generally available in the API. Build full-duplex voice conversations that can continue while a backend model or agent handles reasoning and tools. Use Responses delegation with an OpenAI model, or client delegation to connect your own backend. Voice sessions cost $0.05 per minute, billed per second; backend model and tool usage is charged separately."*
- Model ID `gpt-live-1` (only snapshot; no `-mini` in the API — the mini exists only in ChatGPT). Endpoint: **only** `v1/live/sessions`; not usable on Realtime, Responses, or Chat. Knowledge cutoff Jul 31, 2025. Features: `streaming`, `function_calling`; unsupported: `structured_outputs`. ([model card](https://developers.openai.com/api/docs/models/gpt-live-1))
- Rate limits *"are measured in concurrent sessions. Unsupported usage tiers: Free."* Tier 1: 25, Tier 2: 50, Tier 3: 200, Tier 4: 300, Tier 5: 500.
- SDK support: `openai-python` 3.12.0 and `openai-node` 7.14.0 (both 2026-09-10, "Add Live API"): `client.live.connect()`, `connection.session.start(...)`, `connection.session.input_audio.append(...)`, `connection.response.item.create(...)`, `connection.response.create(...)`.
- Official benchmarks (community announcement by OpenAI staff, [thread](https://community.openai.com/t/introducing-gpt-live-1-in-the-api/1396471)): *"0.798-second turn-taking latency, compared with 1.41 seconds for GPT-Realtime-2.1"*; *"87% tool-calling success and 90% response quality on separate Full Duplex Bench v3 evaluations"*; paired with GPT-6 Astra, 83.6% of Tau3 tasks first-attempt vs 45.7% for gpt-realtime-2.1. Also claimed: *"native ASR transcripts and response text, keyword biasing, explicit turn detection, and improved handling of silence and background noise."* (Note: no `keywords` or turn-detection field exists in the Live schema — see Part B.)
- Custom voices: signed agreement + sales; irrelevant to Seeker (it discards audio).

---

## Part B — The Live Sessions surface, as it actually is

### The three facts that decide Seeker's design

1. **The frontend does not call functions.** [Migration guide](https://developers.openai.com/api/docs/guides/live-migration), verbatim: *"GPT-Live hears the incoming audio, but its voice frontend delegates work instead of issuing ordinary structured function calls. In client mode, `session.delegation.created` carries metadata and timing, without raw audio, task text, or parsed tool arguments. A delegated backend does not automatically receive the waveform."* The frontend's whole action vocabulary is: speak, listen, and emit one event —
   ```json
   {"type": "session.delegation.created", "offset_ms": 1000,
    "delegation": {"id": "item_9tA2…", "type": "delegation", "target": "client" | "responses", "response_id"?: "…"}}
   ```
   *"The delegation object contains metadata, not task text."*
2. **There is no silent/text-only mode.** No `output_modalities`, no `turn_detection`, no transcription config exist in `SessionConfig` (verified against the full reference and SDK types). *"GPT-Live decides when to speak; remove manual audio commits and voice-turn triggers."* Output text exists only as `session.output_transcript.delta` alongside audio. Silence is a *prompted* behavior — the [prompting guide](https://developers.openai.com/api/docs/guides/live-prompting) offers *"Respond when the user asks about [supported topic] or addresses you directly. Otherwise, keep listening."* and *"Do not treat a cough, music, or nearby conversation as a new request."* — and warns that a blanket "never speak" rule *"can also suppress helpful listening sounds."*
3. **The client can drive the backend directly.** `response.create` — *"Request a response from the Live session's Responses backend, or continue a delegated response waiting for tool results."* — and `response.item.create` (queue a `user`/`developer` message or a `function_call_output`) are client commands. The [delegation guide](https://developers.openai.com/api/docs/guides/live-delegation) shows queueing typed input then *"Send `response.create` when ready to run or continue the backend."* Seeker's conductor clock therefore survives on this surface (Part D).

### Session configuration (`session.start`, primary WebSocket)

```json
{"type": "session.start", "session": {
  "model": "gpt-live-1",
  "instructions": "<frontend prompt: role, backchannel/interruption policy, delegation policy — ≤16,384 tokens, immutable>",
  "input": [ {"type":"message","role":"developer","content":[{"type":"input_text","text":"…"}]} ],   // ≤128 msgs / 8,192 tokens; startup only
  "audio": {"format": {"type": "audio/pcm", "rate": 16000}, "output": {"voice": "marin"}},         // 16000 or 24000 Hz; WS only
  "delegation": {"type": "responses", "responses": {
      "model": "gpt-5.6-luna",                       // or gpt-5.6-terra; free string, no allow-list published
      "instructions": "<backend prompt: manuscript, rules, tool procedure>",
      "tools": [{"type": "function", "name": "trigger_presentation_slide", "parameters": {…}, "strict": true}],
      "tool_choice": "auto", "parallel_tool_calls": false, "max_output_tokens": 64,
      "reasoning": {"effort": "none"}, "service_tier": "priority"}},
  "store": false }}
```
- Audio: raw PCM16 mono LE, base64 in `session.input_audio.append`, *"Audio appends have no acknowledgment"*, even byte length. **16 kHz is native** — Seeker's capture format; the 16→24 kHz `LinearResampler` becomes unnecessary.
- Mutability: `model`, `instructions`, `input`, `audio`, `store` are startup-only; `session.update` accepts only `session.delegation.responses` (model, instructions, tools, `tool_choice`, …). Delegation *type* is immutable (`immutable_field_update`).
- Mid-session context channels (all ≤500 tokens, plain string, `delegation_id` required — `null` for session-wide): `session.instructions.append` (*"can interrupt the model's current speech or behavior"*), `session.thinking.append` (*"Silent reasoning or progress context … not spoken on append"*), `session.commentary.append` (spoken, paraphrased). Acks (`…appended`) carry `start_ms`/`end_ms` and *"wait for estimated context injection, not for speech."*
- Auth: `Authorization: Bearer` from the server. No ephemeral keys for Live (browser posts its SDP to *your* server). Transports: WebSocket (Seeker's case), WebRTC, SIP; sideband `…/{id}/attach` for a second server connection; fork `…/{id}/fork` from a stored session.

### Server events Seeker would consume

| Event | Fields | Seeker use |
|---|---|---|
| `session.started` | `session.id`, **`session.expires_at`** (unix s) | schedule rotation before expiry |
| `session.input_transcript.delta` | `delta`, `start_ms`, `end_ms` | tracker feed (native ASR, always on, free; no turn structure, *"do not infer silence from a missing event"*) |
| `session.output_transcript.delta` | same | log; the frontend "spoke" — exclude from tracker |
| `session.output_audio.delta` | base64 | **discard** (no `done` event exists) |
| `session.delegation.created` | `offset_ms`, `delegation{id,target,response_id?}` | the act-anytime signal; stats |
| `response.event` | `delegation_id`, `event` (nested Responses stream) | unwrap; `response.output_item.done` → `function_call{call_id,name,arguments}` → guards → `response.item.create` (`function_call_output`) → `response.create` |
| `session.usage.updated` | `usage.seconds` (snapshot), `context_window.usage_ratio` | cost + compaction watch |
| `session.closed` | `reason ∈ close_requested/expired/content/remote_hangup/connection_lost`, final `usage` | reconnect path |
| `error` | `code` e.g. `immutable_field_update`, `unknown_parameter` | — |

Gotchas from the reference: forwarded Responses lifecycle snapshots *"deliberately contain `response.output: []`, including at `response.completed`"* — collect function calls from `output_item.done`, never from the terminal snapshot; *"an arguments-done event alone is not sufficient to identify the call"*; `response.item.create` has no ack; *"Appending a function result does not automatically continue the response."* No cancel event exists; declining a call = return a cancelled `function_call_output` and don't `response.create`.

### Context, duration, rotation

- *"The default context window holds 128,000 tokens, including your instructions, conversation text, and audio tokens that don't appear in the transcript. … When context usage exceeds 90%, it starts a replacement voice engine within the same session. The replacement receives your original instructions and up to 8,192 tokens of conversation history."* Automatic, no knob; startup instructions survive compaction; appended context may not — re-append `[STATE]` when `usage_ratio` drops.
- Duration cap: **exists but the number is unpublished.** `session.expires_at` is delivered in `session.started`; `reason: "expired"` = *"The session reached its duration limit."* REPORTED (Justin Uberti on X, for ChatGPT, not the API): calls *"can now go up to 2 hours"* thanks to dynamic compaction. No idle timeout is documented; silence is billed.
- No resumption. Rotation = new session seeded via `input` (a `developer` message with client-held `[STATE]` — exactly Seeker's re-priming pattern) or `fork` a `store: true` session. LiveKit-style ~0.1 s reconnects are plausible but unmeasured.
- `store: true` + `GET /v1/live/sessions/{id}/content` → *"binary stereo WAV, with input audio in the left channel"* — a free recording of every service for the eval harness (storage must be enabled for the project; 30-day expiry; ZDR disables).

### What launch-day hands-on reports add (ANECDOTE unless marked)

Coverage is thin — the HN API-launch thread has one comment, no Reddit or Simon Willison post exists — but ~150 same-day integration PRs (Pipecat 1.9.0, LiveKit Agents 1.8.1, Twilio Agent Connect, jambonz, several eval harnesses) carry the useful signal:

- **Measured latency on the GA API.** A healthcare-call harness ([mivas-bench](https://github.com/bluejay-ai-dev/mivas-bench/pull/56)): session start 0.51 s, first greeting audio 1.18 s, end-to-end turn p50 **1.29–1.46 s**. OpenAI's own [cookbook eval harness](https://raw.githubusercontent.com/openai/openai-cookbook/main/examples/audio/duplex_voice_agent_evaluation/recorded-example/results.json) (OFFICIAL, single run, terra backend): response latency mean **1.51 s**; "floor-hold silence" while a delegation ran up to **1.7 s**. Sierra's tau2 harness on a pre-GA snapshot with an Astra backend: response latency 2.54 s. All of these measure *spoken* replies after a user turn — nobody has published delegation→function-call latency, which is Seeker's path and has no speech-synthesis leg. Against a ~1 s song-anticipation budget this is the number to measure first.
- **`session.*.appended` acks are not protocol acks.** They fire only when the caller's audio timeline reaches the injection point; awaiting them *"caused 15-second hangs and `context_injection_incomplete` errors"* (mivas-bench). Only `session.update` is safe to await. Seeker's `[STATE]` appends must be fire-and-forget.
- **The frontend talks over the user and does not reliably yield.** Sierra's metrics on the pre-GA snapshot: yield rate 34–36%, agent-interruption rate ~20%; Agora measured ChatGPT's stop-on-interrupt ~500 ms *slower* than the old voice mode; the SDK's own transcript helper suppresses backchannels ≤1 s by default because they are expected. For Seeker this confirms chatter is normal and prompt-suppressible only partially — fine as long as output is discarded, but it means the frontend's own turns will keep entering (and compacting) its context.
- **Native transcripts lag the audio** — LiveKit: *"Transcripts come after the audio"*; the cookbook README calls them *"coarse transcript frames"* (OFFICIAL). Turn/segment structure must be inferred client-side (Pipecat uses a 0.8 s gap). This argues for the `gpt-live-transcribe` sidecar with `delay: minimal|low` as the tracker's feed rather than the native deltas, to be settled by measurement.
- **Delegations survive overlap.** Pipecat: *"Every tool behaves as `cancel_on_interruption=False`"* … *"a delegation keeps running when that happens"*; and *"The Live API accepts one output per function call"*. Good for Seeker: continuous input never cancels an in-flight decision.
- **Routing quality depends on explicit delegation lines.** A LiveKit demo author: without concrete routing rules in the persona, *"the voice model fails to properly route requests"* ([mahimailabs](https://raw.githubusercontent.com/mahimailabs/gpt-live-voice-agent/main/README.md)) — the delegation policy prompt is load-bearing, and Seeker's triggers ("last line of the current slide") are unlike anything in the documented examples.
- **Confirmed by partner code:** *"gpt-live client delegation has no tool channel, so the model can never call [tools]"* (LiveKit plugin source); 16 kHz PCM input works on the GA API (mivas-bench); audio must be streamed continuously including silence or the model never responds; usage updates arrive about once a minute.
- **Alpha→GA churn:** pre-GA tutorials use renamed events (`delegation.created`, `delegation.context.append`, `turn.created/done` — all gone) and alpha snapshot names (`gpt-live-1-boulder-alpha`, `-diamond-alpha`); read anything older than Sep 10 with care. Azure/Microsoft Foundry lists a dated `gpt-live-1-2026-09-10` snapshot same-day (REPORTED).
- **Music/singing input:** still zero hands-on evidence anywhere, for the API or ChatGPT. Closest datum: Agora's ChatGPT test rejected 30/30 background-speech probes.

---

## Part C — Cost (per-minute rates CONFIRMED from the [pricing page](https://developers.openai.com/api/docs/pricing); totals derived, assumptions stated)

- Frontend: $0.05/min, per-second billing, *"includes time when the user speaks, the assistant speaks, both are silent, or the backend is working."* **90-min service = $4.50 flat**, whether or not the model talks (discarded speech costs nothing extra).
- Backend (Responses, normal token rates; cache reads $0.02/M luna, $0.20/M terra; output $1.20/M luna, $12/M terra). For ~60 backend runs with a ~10k-token cached manuscript prefix + ~1k fresh tokens + ≤300 output tokens each: **gpt-5.6-luna ≈ $0.05–0.10; gpt-5.6-terra ≈ $0.50–1.00**; gpt-6-astra ≈ $2.4–4.5. `service_tier: priority` (Fast mode) doubles backend token cost.
- Optional `gpt-live-transcribe` sidecar (Part E): $0.017/min = $1.53.
- **Total ≈ $4.6–6.0 per 90-min service** versus the pivot's conductor estimate of $14–17 on gpt-realtime-2.1 / ≈$6 on 2.1-mini. The structural saving: the conductor polls the model ~2,000 times per service; here the backend runs only on delegations and tracker-triggered ticks.

---

## Part D — Mapped onto Seeker's architecture

The pivot's "two planes, one arbiter, three clocks" survives — the planes just land on different components than assumed:

| Pivot component | On GPT-Live-1 |
|---|---|
| Perception plane (audio → transcript → tracker) | Native `session.input_transcript.delta` (free) — quality on singing unknown; or a parallel `gpt-live-transcribe` session with `keywords` (the docs themselves recommend *"a separate Realtime session alongside GPT-Live"* for audio-dependent decisions) |
| Decision plane (model that fires the tool) | **The backend Responses model** (`delegation.responses`): holds the manuscript/arrangement in `instructions` (cached prefix), owns `trigger_presentation_slide`, reasons over transcript context. Text-only — it does not hear the band. |
| The "ears" (music, intonation, breath, drum fill) | **The frontend** — the only component that hears audio, and its only lever is *when to delegate*. It is the act-anytime boundary sensor the June research wished for, minus arguments. |
| Clock 1 — model-driven | Frontend delegation on musical/semantic boundaries (`session.delegation.created` → backend run) |
| Clock 2 — conductor | Tracker-sensed boundary → `response.item.create` (`[TRACKER]` hint as a `user`/`developer` item) → `response.create` |
| Clock 3 — tracker autofire | Unchanged (verbatim entries, guards) |
| Arbiter | Unchanged: every function call is client-executed — *"Your application still runs custom functions, enforces permissions"* — so `evaluate_trigger` sits exactly where it does today |
| `[STATE]` / operator override | `session.thinking.append` (frontend, `delegation_id: null`) **and** `response.item.create` (backend). Two channels where the Gemini path had none. |
| Silence discipline | Discard `session.output_audio.delta`; prompt *"Otherwise, keep listening"*; cost-neutral. Whether chatter degrades delegation quality is an empirical question. |

Scored against the pivot's contract (Part I of the design doc): continuous unsegmented input ✅ (*"Stream audio continuously"*, no VAD anywhere); act-anytime decisions ✅ (as delegation) plus client ticks ✅; silent tool calls ⚠️ (calls are silent and client-executed; the *frontend* is not silent, but its audio is discardable); transcript deltas ✅; latency ❓ (0.798 s turn-taking is the official number; delegation→function-call latency is unpublished — Live *"manages persistent WebSocket connections to Responses, prepares the connection and known request configuration in advance"*); 2 h session ⚠️ (cap unpublished; `expires_at` tells you; cheap rotation); cost ✅; guards client-side ✅; 16 kHz native ✅.

**The load-bearing unknowns, in order:** (1) whether a dialogue-trained delegation policy fires reliably on a *monologue* and on *singing* — every documented trigger is "the user asks for X"; Seeker's trigger is "the singer reaches the last line of the slide." (2) Music input, still with zero coverage anywhere. (3) Delegation-to-function-call latency and its jitter — spoken-reply latencies of 1.3–1.5 s on the GA API (Part B) leave little room under a ~1 s song-anticipation budget unless the function-call leg is materially shorter than the speech leg. (4) Whether client `response.create` without a preceding delegation receives the transcript context (documented as supported; context supply unverified). (5) The `expires_at` value and compaction behavior on 90 minutes of monologue.

---

## Part E — `gpt-live-transcribe`: the immediate win (CONFIRMED)

Not part of this launch — released **July 28, 2026** ([changelog](https://developers.openai.com/api/docs/changelog)), after the July research briefing was written, so Seeker never evaluated it. It is the successor to `gpt-realtime-whisper` on Realtime transcription sessions (**not** on `v1/live/sessions`), same $0.017/min, and the [migration cookbook](https://developers.openai.com/cookbook/examples/migrating_from_whisper_to_gpt_transcribe) says outright: *"migrate `gpt-realtime-whisper` to `gpt-live-transcribe` in a Realtime transcription session."*

- The GA Realtime `session.update` → `audio.input.transcription` schema lists `gpt-live-transcribe` in its `model` enum and adds `keywords` (*"Words or phrases to guide transcription of the input audio. Supported by `gpt-transcribe` and `gpt-live-transcribe`"*), `languages` (array; *"Don't send both"* `language` and `languages`), `prompt` (free-form context; *not* supported on whisper), and `delay` ∈ `minimal|low|medium|high|xhigh` (the reference docstring says `delay` is whisper-only in GA sessions while the guide and cookbook set it on `gpt-live-transcribe` — docs contradict; test).
- Keyword rules: one keyword per line, no `<`, `>`, CR, LF; the session update is rejected otherwise.
- Not supported: word-level timestamps, speaker labels, confidence, detected-language output.
- Events unchanged: `conversation.item.input_audio_transcription.delta` / `.completed` — `openai_session.py:462` already consumes them.
- Direction of travel (CONFIRMED): the [deprecations page](https://developers.openai.com/api/docs/deprecations) retires `whisper-1` and the `gpt-4o-transcribe*` models on 2027-02-26 with *"Migrate to gpt-live-transcribe or gpt-transcribe"*; the transcription guide says the whisper-era models *"aren't the recommended starting models for a new transcription integration."*

**For today's conductor this is a config change plus one field:** `transcribe_model: gpt-live-transcribe`, and `_transcription()` gains `keywords` (the song's distinctive lyric words and section labels, scripture book names) and `languages: ["en"]`. It is the OpenAI analog of Gemini's `custom_vocabulary` ([Aug briefing](gemini-3-5-transcribe.md)), on the socket Seeker already holds.

---

## Part F — Verdict and the revised upgrade plan

**In one sentence:** GPT-Live-1 delivers act-anytime *perception* and the timing decision, but routes the *action* through a backend text model — which is fine, because that split is Seeker's architecture already, and the client keeps its own tick on the same backend; what changes is that the upgrade is a new brain class, not a config flip.

What the pivot got right: the audio plane, tool plane, safety plane, and tracker are untouched; `RealtimeBrain` is the seam; the model owns the clock in full-duplex mode. What it got wrong: `turn_mode: full_duplex` on `openai_session.py` (and the docstrings in `config.py:74` and `openai_session.py:22–26` describing it) assume Realtime events and a frontend that emits function calls. Neither holds. The pivot's day-one test matrix (Part VI) is still the right list; item 1 (music input) is joined by "does delegation fire on lyric boundaries."

Revised plan, in priority order (steps 1–2 are implemented in this branch: `gpt-live-transcribe` + keyword hints in `openai_session.py`/`perception.py`, and `LiveSession` in `seeker/live_session.py` behind `provider: openai_live`; steps 3–4 are the bake-off):

1. **Now, no architecture change:** switch the conductor's transcription to `gpt-live-transcribe` with `keywords` (Part E). Measure tracker autofire/boundary-tick timing against today's whisper feed on recorded services.
2. **Prototype `LiveSession(RealtimeBrain)`** — `seeker/live_session.py`, `provider: openai_live`. Frontend prompt = silent-sensor persona with a delegation policy written around slide boundaries; backend = `gpt-5.6-luna` (escalate to terra if decisions are wrong), manuscript in backend `instructions`, `trigger_presentation_slide` as a strict function, `reasoning.effort: none`, `parallel_tool_calls: false`, `max_output_tokens: 64`, `service_tier: priority`; discard output audio; feed the tracker from native transcript deltas *or* a parallel `gpt-live-transcribe` session (measure which is faster — native deltas reportedly lag the audio); keep the conductor's boundary ticks as `response.item.create` + `response.create`; `[STATE]` on both channels, sent fire-and-forget (never await `*.appended`); rotate ahead of `expires_at` with `input` re-priming. Daemon, guards, tracker, prompts-above-the-protocol untouched.
3. **Day-one bake-off on recorded worship + sermon audio** (board mix and vocals-only stems): delegation firing rate and timing vs gold boundaries; delegation→REST latency distribution; false fires; native-transcript lyric WER vs `gpt-live-transcribe`+keywords; behavior across 90 minutes (compaction, `expires_at`, cost from `session.usage.updated` and nested `response.completed.usage`). Enable `store: true` on test runs to bank the stereo recordings for the harness.
4. **Keep the conductor as the fallback** per service type, as the pivot planned; run `openai_live` for songs first (where act-anytime timing matters most), sermons on the conductor until the bake-off says otherwise.
5. **Do not** try to make the frontend the decision brain — it cannot carry arguments — and do not put the manuscript in the frontend prompt (16k cap, *"the live model has a small context window"*); lyrics and section structure only.
