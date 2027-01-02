# Seeker Sync in Chrome

[Seeker Sync](../README.md) as a web page, without anything to install: no Python, no Node, no ffmpeg. It is the same page and the
same follower, and it listens with the same speech model. **No sound, no words and no script leave the computer.** The page is only
files; the host does nothing with it but hand them out.

Made for Chrome on a computer, where it was tried in Chrome 159. The page fits a phone too. Browsers without
[JSPI](https://v8.dev/blog/jspi) get a second runtime, which uses the processor alone. Safari, Firefox and real phones were not tried.

## Open it

**<https://vrwarp.github.io/seeker/sync/>**. The first visit downloads about 150 MB, and after that it starts without internet.
A newer version is fetched in the background, and the page starts again with it by itself. While it listens it never does: then there is a
button, **Update**. **Force update** in Settings fetches the app anew and keeps the script and what was learned.

**Install as an app**, in Settings, gives it an icon of its own. On an iPhone and in Safari it shows the steps that it takes there.

## Or run it on this computer

Needs Node 22, pnpm and [uv](https://docs.astral.sh/uv/). The first time it fetches about 450 MB to build from:

```bash
pnpm install && pnpm sync:web
```

Open `http://localhost:8686`. Press **Open script**, then **Open the example script**, then **Start listening**, and read
[the example talk](../examples/lost-sheep.said.txt) aloud.

## With a real microphone

1. Open the page at its address above, or at `http://localhost:8686`. It has to be HTTPS or this computer. At any other address Chrome gives out no microphone.
2. Press **Start listening** and allow the microphone when Chrome asks. On a Mac, macOS asks once for Chrome as well.
3. In **Settings**, choose the sound input: Chrome tells their names only once it is allowed. Speak: the bar moves, and
   below it is what was heard. The bar should say **Good**.

If a script was open while you tried, press **From the top** before the talk. Chrome's own filters for calls are off, so a feed from
the mixer is taken as it is.

## On a Sunday

1. **Settings:** choose the sound input. Under **How the speaker marks a script**, what the colors of highlights mean can be changed, with the
   script that is open as the example. Until then it is [the usual way](../examples/speaker.yaml). The same file works on the computer: Export and Import.
2. **Open script:** a PDF or a text. The words of its slides go into the same window, a paragraph for each slide.
3. **Start**, and **From the top** when the sermon begins.

To rehearse, give it a recording under Settings. **Play the sound**, which is there while it listens, plays on this device what it hears: use headphones, or the microphone hears it again.

- **If the page is closed or Chrome stops,** open it again and press Start. It has the script, the slides and the last sure place for three hours. A talk that was interrupted so teaches no more shorthand.
- **Without internet** it works from the second time on.
- **What it learns of the shorthand** is kept in this browser. A head start comes from the files in `.seeker/shorthand/` of the Seeker on your Mac: give it a ZIP of that folder, or the files, under Settings. In Finder, Command-Shift-. shows folders that begin with a dot, and a right click compresses one. **Export** there makes such a ZIP, for another browser or to unpack into the Mac's `.seeker/`. It has words of the scripts and talks in it: do not publish it.
- **Another browser or another address of the page** knows nothing of this one. **Forget** deletes the script and what was learned.

## Graphics chip or processor

The model is downloaded once, in eight bits and packed: 101 MB. WebGPU cannot calculate with those eight bits, so for the graphics chip
the page turns them back into fractions of 16 bits after the download ([`expand.js`](src/expand.js)). That needs 230 MB of its memory.

When it starts, the page measures the graphics chip. If ten seconds of sound take it more than 150 ms, it measures the processor too and takes the
quicker one. Settings show the times, and can force either. If the graphics chip fails in the middle, the processor goes on.

Sync needs an answer once a second, so **on a computer that also draws the slides, the processor may be the better choice** even when it is slower.

## Where it is published

[`pages.yml`](../../.github/workflows/pages.yml) builds it and puts it on GitHub Pages whenever something in it changes on `main`.
It is in the folder `sync/`, so that Seeker itself can have the address above; [`moved/`](moved) sends those on who know it from there.
It needs **Settings > Pages > Source: GitHub Actions** in the repository, once. Everybody with the address can open the page, and each
sees only what is in their own browser. Other Pages of the same account share that address, and could read what the page keeps.

## Put it on another host

```bash
pnpm sync:web build
```

Copy the folder `sync/web/dist` to any host with HTTPS, also into a subfolder. No file in it is larger than 20 MB. Threads need two headers,
which `_headers` asks for on Cloudflare Pages and Netlify; on other hosts [a service worker](src/sw.js) adds them, and the page loads twice the first time.
There is nothing private in the folder. The speech model is NVIDIA's and Suno.ai's under CC BY 4.0: [`credits.txt`](src/credits.txt) says so, and Settings link to it.

## What the version on the computer has and this has not

- **Slides from ordo**, and which of them is up. ordo refuses pages of another address.
- **Slides read off pictures** by Claude.
- **The journal** of what was heard.

## Files

| File                                                                                                             | What it does                                                                        |
| ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| [`build.mjs`](build.mjs), [`fetch.mjs`](fetch.mjs), [`serve.mjs`](serve.mjs)                                     | Make `dist`, and serve it here                                                      |
| [`src/engine.js`](src/engine.js)                                                                                 | Answers Sync's page as its server would; the sound; what is kept                    |
| [`src/panel.js`](src/panel.js)                                                                                   | Start, Stop and Settings                                                            |
| [`src/sermon.js`](src/sermon.js), [`src/notation.js`](src/notation.js)                                           | The window for a script and its slides, and the editor for how a speaker marks one  |
| [`src/sync-worker.js`](src/sync-worker.js), [`glue.py`](glue.py)                                                 | Sync's Python, unchanged, in [Pyodide](https://pyodide.org)                         |
| [`src/asr-worker.js`](src/asr-worker.js), [`src/features.js`](src/features.js), [`src/expand.js`](src/expand.js) | Sound to words                                                                      |
| [`model/`](model)                                                                                                | The model's graph for WebGPU, without weights, and [how it was made](model/make.py) |
| [`check.mjs`](check.mjs)                                                                                         | The whole app in Chrome, with a WAV as its microphone                               |

When `sync/` or `ears/words.py` changes, building again is enough.
