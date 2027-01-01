/**
 * The speech model, as it is downloaded and as the graphics chip wants it.
 *
 * It comes in eight bits, packed, for the processor and for the graphics chip alike. WebGPU cannot calculate with
 * those, so for it every weight is turned back into a fraction here. `weights.json` says where each lies.
 */

/** Fetches the packed parts and unpacks them into one piece. `told` hears how much has arrived, from 0 to 1. */
export async function fetchModel(folder, { parts, bytes }, told = () => undefined) {
  const model = new Uint8Array(bytes);
  const packedBytes = parts.reduce((sum, part) => sum + part.packed, 0);
  let arrived = 0;
  await Promise.all(
    parts.map(async ({ name, at, bytes: length }) => {
      const answer = await fetch(new URL(name, folder));
      if (!answer.ok) throw new Error(`The speech model could not be fetched (${answer.status}).`);
      const counted = new TransformStream({
        transform(chunk, controller) {
          arrived += chunk.length;
          told(arrived / packedBytes);
          controller.enqueue(chunk);
        },
      });
      let end = at;
      const reader = answer.body
        .pipeThrough(counted)
        .pipeThrough(new DecompressionStream('gzip'))
        .getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        model.set(value, end);
        end += value.length;
      }
      if (end !== at + length) throw new Error('The speech model did not arrive whole.');
    }),
  );
  return model;
}

/** The weights as fractions of 16 or 32 bits, one after another as the graph expects them. */
export function expand(model, weights, bits) {
  const width = bits / 8;
  const padded = (count) => Math.ceil((count * width) / 16) * 16;
  const all = new ArrayBuffer(weights.reduce((sum, { count }) => sum + padded(count), 0));
  const Numbers = bits === 16 ? Float16Array : Float32Array;
  let at = 0;
  for (const { from, count, scale, zero, signed } of weights) {
    const into = new Numbers(all, at, count);
    if (scale === undefined) {
      into.set(new Float32Array(model.slice(from, from + 4 * count).buffer));
    } else {
      // There are only 256 different ones in each.
      const table = Numbers.from(
        { length: 256 },
        (_, byte) => ((signed ? (byte << 24) >> 24 : byte) - zero) * scale,
      );
      for (let i = 0; i < count; i += 1) into[i] = table[model[from + i]];
    }
    at += padded(count);
  }
  return new Uint8Array(all);
}

export async function unpacked(url) {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${url} could not be fetched (${answer.status}).`);
  return new Uint8Array(
    await new Response(answer.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer(),
  );
}
