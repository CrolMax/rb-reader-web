const MAX_BYTES = 64 * 1024 * 1024;
const decoder = new TextDecoder();
const imageTypes = { png:"image/png", jpg:"image/jpeg", jpeg:"image/jpeg",
  webp:"image/webp", gif:"image/gif", svg:"image/svg+xml" };

export function basename(path) {
  return String(path || "").split(/[/\\]/).pop().toLowerCase();
}

function zipDirectory(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = offset => view.getUint16(offset, true);
  const u32 = offset => view.getUint32(offset, true);
  let end = bytes.length - 22;
  const limit = Math.max(0, end - 65535);
  for (; end >= limit; end--) {
    if (u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === bytes.length) break;
  }
  if (end < limit || u16(end + 4) || u16(end + 6) || u16(end + 8) !== u16(end + 10)) {
    throw new Error("Archivio ZIP non valido.");
  }
  const count = u16(end + 10);
  let cursor = u32(end + 16);
  const entries = [];
  if (cursor + u32(end + 12) > end) throw new Error("Indice ZIP non valido.");
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || u32(cursor) !== 0x02014b50) throw new Error("Indice ZIP incompleto.");
    const nameStart = cursor + 46;
    const nameEnd = nameStart + u16(cursor + 28);
    if (nameEnd > end) throw new Error("Indice ZIP incompleto.");
    entries.push({
      flags: u16(cursor + 8), method: u16(cursor + 10), crc: u32(cursor + 16),
      compressed: u32(cursor + 20), size: u32(cursor + 24), offset: u32(cursor + 42),
      path: decoder.decode(bytes.subarray(nameStart, nameEnd)).replaceAll("\\", "/")
    });
    cursor = nameEnd + u16(cursor + 30) + u16(cursor + 32);
  }

  return {
    entries,
    async extract(entry) {
      const { offset, flags, method, size, crc, compressed } = entry;
      if (flags & 1 || offset + 30 > end || u32(offset) !== 0x04034b50) {
        throw new Error("File ZIP protetto o non valido.");
      }
      const start = offset + 30 + u16(offset + 26) + u16(offset + 28);
      if (start + compressed > end) throw new Error("File ZIP incompleto.");
      const data = bytes.subarray(start, start + compressed);
      if (method === 0 && data.length === size) return data;
      if (method !== 8 || typeof DecompressionStream !== "function") {
        throw new Error("Compressione ZIP non supportata da questo browser.");
      }
      // ZIP Deflate can be wrapped in gzip, whose decoder is available on Safari.
      const header = new Uint8Array([31,139,8,0,0,0,0,0,0,255]);
      const trailer = new DataView(new ArrayBuffer(8));
      trailer.setUint32(0, crc, true);
      trailer.setUint32(4, size, true);
      const stream = new Blob([header, data, trailer.buffer]).stream();
      const reader = stream.pipeThrough(new DecompressionStream("gzip")).getReader();
      const result = new Uint8Array(size);
      let written = 0;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (written + value.length > size) throw new Error("Dimensione ZIP non valida.");
          result.set(value, written);
          written += value.length;
        }
      } catch {
        await reader.cancel().catch(() => {});
        throw new Error("Un file del pack ZIP è danneggiato.");
      }
      if (written !== size) throw new Error("File ZIP incompleto.");
      return result;
    }
  };
}

export async function readPack(file) {
  if (file.size > MAX_BYTES) throw new Error("Il pack supera 64 MB.");
  const zip = zipDirectory(new Uint8Array(await file.arrayBuffer()));
  const roadbook = zip.entries.find(entry => entry.path.toLowerCase() === "rb.json") ||
    zip.entries.find(entry => basename(entry.path) === "rb.json");
  if (!roadbook) throw new Error("Nel pack manca rb.json.");
  if (roadbook.size > MAX_BYTES) throw new Error("Il roadbook supera 64 MB.");
  let data;
  try {
    data = JSON.parse(decoder.decode(await zip.extract(roadbook)));
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error("Il file rb.json non è leggibile.");
    throw error;
  }
  const notes = Array.isArray(data?.notes)
    ? data.notes.filter(note => note && typeof note === "object" && !Array.isArray(note))
    : [];
  if (!notes.length) throw new Error("Nel roadbook non ci sono note.");

  const wanted = new Set(notes.flatMap(note => Array.isArray(note.icons)
    ? note.icons.map(icon => basename(icon?.file || icon?.name)) : []));
  const folder = roadbook.path.slice(0, roadbook.path.lastIndexOf("/") + 1);
  const icons = new Map();
  let total = roadbook.size;
  for (const entry of zip.entries) {
    const name = basename(entry.path);
    const type = imageTypes[name.split(".").pop()];
    if (!type || !wanted.has(name) || icons.has(name) || !entry.path.startsWith(folder)) continue;
    total += entry.size;
    if (total > MAX_BYTES) throw new Error("Il roadbook e le icone superano 64 MB.");
    icons.set(name, new Blob([await zip.extract(entry)], { type }));
  }
  const titleKeys = ["titolo", "title", "name", "rb_name", "roadbook", "packName"];
  const title = [data.meta, data].flatMap(source => titleKeys.map(key => source?.[key]))
    .find(value => typeof value === "string" && value.trim()) || file.name.replace(/\.zip$/i, "");
  return { title, notes, icons };
}
