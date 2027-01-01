# Seeker in Chrome: can it be done, and how fast is it?

Investigated 31 December 2026, in Chrome 159 on Linux, with a prototype that is [in this folder](code). Nothing in Seeker was changed for it.

## The answer

- **Seeker Sync: yes, and it already runs.** The page, the follower and the speech model all run in one Chrome tab: no Python to
  install, no process behind it, no sound leaving the computer. It needs no graphics chip. Its Python runs as it is.
- **The whole engine: yes in principle, with one number missing.** Songs need a model ten times heavier. Its network runs on
  WebGPU and gives the right results, but how fast it is on a Mac has to be [measured there](#measure-it-on-your-mac): this was
  done on a machine without a graphics chip. My estimate is 0.3 to 0.9 s for each second of sound on an M4. It has to be under 1.
- **No other model is needed for Sync.** For songs there is one much smaller candidate worth testing.
- **What a browser cannot do by itself is reach the presenter.** ordo refuses pages from other addresses today. That is a small change in ordo.

**Recommendation:** make Sync a web app. Decide on songs after the two measurements under [What to do next](#what-to-do-next).

![Seeker Sync's own page in Chrome, following a spoken test talk](sync-in-chrome.png)

## Seeker Sync: what was measured

The machine: 4 cores of an Intel Xeon at 2.3 GHz. An M4 is a good deal faster, so read these as the slow end.

| | In Chrome | Natively, same machine |
| --- | ---: | ---: |
| Words in 10 s of sound, 1 thread | 604 ms | 307 ms |
| 2 threads | 336 ms | 202 ms |
| 4 threads | 225 ms | 152 ms |
| Follower, each 100 ms of sound | 0.4 ms | not measured |
| Follower with new words, at the end of a 5,900-word sermon | 35 ms | not measured |
| From opening the page to ready, files already on the computer | 3.5 to 4 s | not measured |

Sync asks for words once a second, so with 2 threads Chrome is busy a third of the time, on this old processor.

- **Same words.** In the ten-second window compared, Chrome made out exactly the same words as the native program, each within 0.08 s.
- **Same place.** A made-up talk of 83 s, spoken by a synthetic voice and played into Chrome as its microphone, was followed from
  the first mark to the last. It passed the same six marks and ended on the same word as the native program.
- **Same script.** A PDF with coloured marks was read in 0.9 s, with the same result.
- **Memory.** The Python side stays at 113 MB through a whole sermon. The speech model comes on top of that.
- **Download.** About 180 MB before compression, once: the model 132, Python with its libraries 22, Sync and word lists 12, the runtime 15.

Not tested: a real microphone, a real sermon, 45 minutes without a break, the real Mac. The voice was clean and close to the script,
so this shows that the port is faithful, not how good Sync is.

## Songs: what was measured

The singing model (`w2v-bert-2.0-music-lyrics-ctc`, 580 million weights) needs 615 billion operations for its ten-second window,
once a second. Its real weights could not be fetched here. I used a network of the same architecture with random ones, which takes the same time.

| | Size | Time for 10 s of sound | |
| --- | ---: | ---: | --- |
| On the processor in Chrome, 8 bits, 4 threads | 813 MB | 4.1 s | Too slow, and an M4 would at best be borderline |
| On WebGPU, 16 bits | 1.16 GB | **to be measured** | 2 layers checked: runs there entirely, results as natively to 0.00001 |
| On WebGPU, 4 bits | 0.44 GB | **to be measured** | 2 layers checked: runs there entirely, the same best letter as natively 98 % of the time, with random weights |
| Following a 24-slide song, a second's step | | 43 ms | 20 ms natively, same slides in the same order |

- **The estimate.** An M4's graphics chip can do [3.4 to 4.3 trillion operations a second](https://www.cpu-monkey.com/en/igpu-apple_m4_10_core) on paper, with 8 or 10 cores.
  At 20 to 50 % of that, the window takes 0.3 to 0.9 s. That share is a guess. Natively, both models and all the rest take about a third of a second. WebGPU will be slower than that.
- **The whole network loads and runs** in Chrome in its 4-bit form, on a graphics chip imitated by the processor. With 16-bit numbers, as on a
  Mac, it has not run yet: that imitation has none.
- **Four bits save memory and download, not necessarily time.** They may also cost accuracy, which was not measured.
- **If it is too slow:** listen every 1.5 s instead of every second, or give the model 6 s instead of 10, since only the last four seconds of its
  answer are used. Either saves a third or more. Both need a check on the golden set.

## Would another model fit the web better?

| For | Model | Size | Verdict |
| --- | --- | ---: | --- |
| Speech | **Parakeet TDT-CTC 110M**, as now | 132 MB | **Keep.** Fast enough on the processor, which leaves the graphics chip to songs |
| Speech | [Moonshine streaming small](https://arxiv.org/html/2602.12241v1), 123M, MIT | about the same | Words could come sooner: it is made for streams. But Sync's README found that sooner words would hardly help. [A WebGPU version exists](https://huggingface.co/danyalmalik/Moonshine-Streaming-Small-ONNX-WebGPU) |
| Speech | [Nemotron streaming 0.6B](https://huggingface.co/mja00/nemotron-speech-streaming-en-0.6b-webgpu) | 680 MB | More accurate, but competes with the singing model for the graphics chip. A candidate for the second ear instead of Qwen3-ASR |
| Speech | [Chrome's own recognition on the device](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition) | a language pack | Nothing to ship, but Google can change it at any time, and I have not checked that it gives each word's time. Not for this |
| Songs | `w2v-bert-2.0-music-lyrics-ctc`, as now | 0.44 to 1.16 GB | Keep if the Mac is fast enough |
| Songs | **[ultrastar_pitch's lyrics model](https://github.com/paradigmn/ultrastar_pitch/releases/tag/models-v3)**, trained on singing, MIT | 189 MB | **Test it.** In Chrome it took 1.2 s here on the processor alone, a third of the big one. It also gives letters every 20 ms, so it fits Seeker's follower. But it learned from voices without a band, and Seeker hears the band |
| Everything | Gemini Live Duplex 1, in the cloud | none | Works from a browser with short-lived tokens from a small server. About $8 to $10 a service, and [it has not been shown to hear singing](../gemini-live-duplex-1.md) |

## The pieces of the whole engine

| Piece | In the browser | Work |
| --- | --- | --- |
| Engine, tracker, guards | `engine.ts` and all it uses, 4,200 lines, import nothing from Node | Small |
| Sync's and the songs' Python | Runs as it is, in Pyodide | Small |
| Microphone or sound card | An audio worklet instead of ffmpeg. Chrome's echo and noise filters have to be off | Done in the prototype |
| Recordings | Chrome plays them. A whole service at once takes much memory | Small |
| Console | Its page talks through `/api`, as Sync's does, so the same trick works | Medium |
| Claude for announcements and sermon | Anthropic's library can be used in a page. The key is then in that browser | Small |
| Journal, songs, shorthand | Files in the browser's private storage instead of a folder | Medium |
| State after a crash, copilot | Pi Durable keeps them in SQLite on disk. Needs another store, or goes | Medium |
| The singing model | WebGPU, its sound features rewritten in JavaScript, and a place to host it | Medium, and the one open risk |
| ordo | Refuses writes and live connections from a page of another address ([why](../../../src/presenter/ordo-api.md)). Serve Seeker's page from ordo itself, or let ordo allow its address | Small, but in ordo |
| ProPresenter | Plain HTTP. I found no word on whether it lets web pages in; if not, it takes a Chrome extension or a small helper | Unknown |

Chrome also asks before a public page may reach [the local network](https://developer.chrome.com/blog/local-network-access). That is one click, once.

## What it costs

- **To run:** nothing per service. The models run on the computer, and the site is static files. Hosting has to send two headers
  (`COOP` and `COEP`) for threads. The optional Claude features cost what they cost now: about 2 cents for announcements and 9 for a sermon.
- **To build Sync:** little. The prototype is about 450 lines, and the page and the follower are the originals. Missing are keeping what was learned,
  the slides from ordo, starting again after a crash, working without internet, and the screen staying on.
- **To build the rest:** several times that, mostly in the rows marked medium above.
- **What is given up:** a tab can be closed by accident, and Chrome may delete stored data when the disk is full unless it is asked not to.
  For changing slides in a live service, that matters more than for Sync, which changes nothing.
- **Two versions to keep?** Not for Sync: both use the same Python and the same page.

## Measure it on your Mac

Needs Node 22 and uv, as Sync does. The first start fetches about 460 MB into `~/.cache/seeker-web-port`; delete that folder when you are done:

```bash
node docs/research/web-port/code/serve.mjs
```

1. **Songs:** open `http://localhost:8686/port/gpu.html` in Chrome and press **Measure**. Under 500 ms for ten seconds of sound: go ahead.
   500 to 900: it works with one of the savings above. More: songs need the smaller model, or stay native.
2. **Sync:** open `http://localhost:8686`, then **Example script** or **Open script**, and **Microphone** or a recording. It uses the example's conventions for
   marks (green is a slide, cyan a time). Nothing is uploaded.

## What to do next

1. Run both measurements above. A few minutes.
2. Play a past sermon through Sync in Chrome and natively, and compare with `seeker_sync.score`.
3. If both hold, turn the prototype into the web version of Sync, served by ordo or as a static site.
4. Before any work on songs: score the smaller singing model, and the big one in 4 bits, on the golden set. That can be done natively.

## The prototype

| File | What it does |
| --- | --- |
| [`serve.mjs`](code/serve.mjs), [`setup.mjs`](code/setup.mjs) | Fetch what is needed, and serve files. No logic of Seeker's |
| [`shim.js`](code/shim.js) | Answers Sync's own page in the browser as the server would |
| [`sync-worker.js`](code/sync-worker.js), [`glue.py`](code/glue.py) | Sync's Python in Pyodide |
| [`asr-worker.js`](code/asr-worker.js), [`features.js`](code/features.js) | The speech model on the processor |
| [`gpu.js`](code/gpu.js), [`make-graphs.py`](code/make-graphs.py) | The speed test of the singing model |
| [`check.mjs`](code/check.mjs) | Plays a WAV into Chrome as its microphone and prints what was followed |
