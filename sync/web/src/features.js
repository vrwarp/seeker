// NeMo's log-mel features, as sherpa-onnx makes them: 16 kHz, 25 ms Hann, 10 ms hop, 512 FFT, 80 Slaney mels, per-feature normalised.
const N = 512,
  WIN = 400,
  HOP = 160,
  MELS = 80;
const win = Float64Array.from({ length: WIN }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WIN - 1)));
const hz2mel = (f) => (f < 1000 ? (f * 3) / 200 : 15 + Math.log(f / 1000) / (Math.log(6.4) / 27));
const mel2hz = (m) => (m < 15 ? (m * 200) / 3 : 1000 * Math.exp(((m - 15) * Math.log(6.4)) / 27));
const bank = (() => {
  const top = hz2mel(8000),
    p = Array.from({ length: MELS + 2 }, (_, i) => mel2hz((top * i) / (MELS + 1)));
  return Array.from({ length: MELS }, (_, m) => {
    const [l, c, r] = [p[m], p[m + 1], p[m + 2]];
    const w = [];
    let first = -1;
    for (let k = 0; k <= N / 2; k++) {
      const f = (k * 16000) / N;
      const v = (Math.max(0, Math.min((f - l) / (c - l), (r - f) / (r - c))) * 2) / (r - l);
      if (v > 0) {
        if (first < 0) first = k;
        w[k - first] = v;
      }
    }
    return { first, w: Float64Array.from(w) };
  });
})();
const rev = new Uint16Array(N),
  cosT = new Float64Array(N / 2),
  sinT = new Float64Array(N / 2);
for (let i = 0; i < N; i++) {
  let r = 0;
  for (let b = 0; b < 9; b++) r |= ((i >> b) & 1) << (8 - b);
  rev[i] = r;
}
for (let i = 0; i < N / 2; i++) {
  cosT[i] = Math.cos((2 * Math.PI * i) / N);
  sinT[i] = -Math.sin((2 * Math.PI * i) / N);
}
export function features(x) {
  const T = Math.floor(x.length / HOP),
    out = new Float32Array(MELS * T),
    re = new Float64Array(N),
    im = new Float64Array(N);
  const at = (i) => {
    const L = x.length;
    if (i < 0) i = -i - 1;
    if (i >= L) i = 2 * L - 1 - i;
    return x[i];
  };
  for (let t = 0; t < T; t++) {
    re.fill(0);
    im.fill(0);
    const s = t * HOP + HOP / 2 - WIN / 2;
    for (let i = 0; i < WIN; i++) {
      const v = (at(s + i) - 0.97 * (i ? at(s + i - 1) : at(s))) * win[i];
      re[rev[i]] = v;
    }
    for (let len = 2; len <= N; len <<= 1) {
      const h = len >> 1,
        st = N / len;
      for (let a = 0; a < N; a += len)
        for (let j = 0; j < h; j++) {
          const c = cosT[j * st],
            d = sinT[j * st],
            p = a + j,
            q = p + h;
          const tr = re[q] * c - im[q] * d,
            ti = re[q] * d + im[q] * c;
          re[q] = re[p] - tr;
          im[q] = im[p] - ti;
          re[p] += tr;
          im[p] += ti;
        }
    }
    for (let m = 0; m < MELS; m++) {
      const { first, w } = bank[m];
      let e = 0;
      for (let k = 0; k < w.length; k++) {
        const b = first + k;
        e += w[k] * (re[b] * re[b] + im[b] * im[b]);
      }
      out[m * T + t] = Math.log(e + 2 ** -24);
    }
  }
  for (let m = 0; m < MELS; m++) {
    let s = 0,
      q = 0;
    for (let t = 0; t < T; t++) s += out[m * T + t];
    s /= T;
    for (let t = 0; t < T; t++) q += (out[m * T + t] - s) ** 2;
    q = Math.sqrt(q / (T - 1)) + 1e-5;
    for (let t = 0; t < T; t++) out[m * T + t] = (out[m * T + t] - s) / q;
  }
  return { data: out, T };
}
export function words(logp, dims, tokens) {
  const [, T, V] = dims,
    out = [];
  let prev = -1;
  for (let t = 0; t < T; t++) {
    let b = 0,
      v = -Infinity;
    for (let k = 0; k < V; k++)
      if (logp[t * V + k] > v) {
        v = logp[t * V + k];
        b = k;
      }
    if (b !== prev && b !== V - 1) {
      const p = tokens[b];
      if (/^[ \u2581]/.test(p) || !out.length) out.push([t * 0.08, p.replace(/[ \u2581]/g, '')]);
      else out.at(-1)[1] += p;
    }
    prev = b;
  }
  return out.filter((w) => w[1]);
}
