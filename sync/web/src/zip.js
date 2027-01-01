/** The files of a ZIP, as {name, text}, without their folders. What a Mac adds of its own is left out. */
export async function unzip(buffer, wanted = () => true) {
  const view = new DataView(buffer);
  const broken = () => new Error('This ZIP is damaged, or of a kind that cannot be read here.');
  // Its list of files is at the end, where only a comment can follow.
  let end = buffer.byteLength - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw broken();
  const files = [];
  try {
    let at = view.getUint32(end + 16, true);
    for (let left = view.getUint16(end + 10, true); left > 0; left--) {
      if (view.getUint32(at, true) !== 0x02014b50) throw broken();
      const [flags, how] = [view.getUint16(at + 8, true), view.getUint16(at + 10, true)];
      const [packed, long] = [view.getUint32(at + 20, true), view.getUint16(at + 28, true)];
      const from = view.getUint32(at + 42, true);
      const path = new TextDecoder().decode(new Uint8Array(buffer, at + 46, long));
      at += 46 + long + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
      const name = path.split('/').at(-1);
      if (!name || name.startsWith('.') || path.startsWith('__MACOSX/') || !wanted(name)) continue;
      if (flags & 1) throw new Error('This ZIP has a password. Make one without.');
      if (how !== 0 && how !== 8) throw broken();
      const start = from + 30 + view.getUint16(from + 26, true) + view.getUint16(from + 28, true);
      const body = new Blob([new Uint8Array(buffer, start, packed)]).stream();
      const plain = how === 8 ? body.pipeThrough(new DecompressionStream('deflate-raw')) : body;
      files.push({ name, text: await new Response(plain).text() });
    }
  } catch (error) {
    throw error instanceof RangeError || error instanceof TypeError ? broken() : error;
  }
  return files;
}

/** Files that a person chose, with those in a ZIP in its place. */
export async function opened(chosen, wanted) {
  const all = await Promise.all(
    chosen.map(async (file) => {
      if (!/\.zip$/i.test(file.name)) return [{ name: file.name, text: await file.text() }];
      const found = await unzip(await file.arrayBuffer(), wanted);
      if (!found.length) throw new Error(`${file.name} has no files from Seeker's shorthand folder.`);
      return found;
    }),
  );
  return all.flat();
}

function crc32(bytes) {
  let crc = -1;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

/** A ZIP of {name, text}, in a folder. Nothing is packed: these files are small. */
export function zip(files, folder, now = new Date()) {
  const [bodies, list] = [[], []];
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const record = (...fields) => {
    const view = new DataView(new ArrayBuffer(fields.reduce((sum, [bytes]) => sum + bytes, 0)));
    let at = 0;
    for (const [bytes, value] of fields) {
      if (bytes === 2) view.setUint16(at, value, true);
      else view.setUint32(at, value, true);
      at += bytes;
    }
    return new Uint8Array(view.buffer);
  };
  let at = 0;
  for (const { name, text } of files) {
    const [path, body] = [`${folder}/${name}`, text].map((each) => new TextEncoder().encode(each));
    // Version 2.0, names in UTF-8, not packed, when, checksum, both sizes, the length of the name, nothing extra.
    const about = [
      [2, 20],
      [2, 0x800],
      [2, 0],
      [2, time],
      [2, date],
      [4, crc32(body)],
      [4, body.length],
      [4, body.length],
      [2, path.length],
      [2, 0],
    ];
    const head = record([4, 0x04034b50], ...about);
    bodies.push(head, path, body);
    list.push(record([4, 0x02014b50], [2, 20], ...about, [2, 0], [2, 0], [2, 0], [4, 0], [4, at]), path);
    at += head.length + path.length + body.length;
  }
  const long = list.reduce((sum, { length }) => sum + length, 0);
  const end = record(
    [4, 0x06054b50],
    [2, 0],
    [2, 0],
    [2, files.length],
    [2, files.length],
    [4, long],
    [4, at],
    [2, 0],
  );
  return new Blob([...bodies, ...list, end], { type: 'application/zip' });
}

/** To the downloads. */
export function save(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
