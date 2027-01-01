/** The sound, 16 kHz mono, in pieces of 100 ms. */
registerProcessor(
  'mic',
  class extends AudioWorkletProcessor {
    #piece = new Float32Array(1600);
    #filled = 0;
    #pieces = 0;
    process([input]) {
      for (const sample of input[0] ?? []) {
        this.#piece[this.#filled++] = sample;
        if (this.#filled < 1600) continue;
        this.port.postMessage({ at: 100 * this.#pieces++, pcm: this.#piece.slice() });
        this.#filled = 0;
      }
      return true;
    }
  },
);
