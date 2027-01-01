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
