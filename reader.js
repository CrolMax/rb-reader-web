import { readPack } from "./pack.js";
import { drawTulip, number } from "./tulip.js";

const byId = id => document.getElementById(id);
const input = byId("pack");
const prev = byId("prev");
const next = byId("next");
const count = byId("count");
const notesNode = byId("notes");
const kmFormat = new Intl.NumberFormat("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

let database;
let cards = [];
let iconAssets = new Map();
let active = 0;
let loading = false;

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("rb-reader-web", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("roadbook");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function storage(mode, work) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction("roadbook", mode);
    const result = work(transaction.objectStore("roadbook"));
    transaction.oncomplete = () => resolve(result());
    transaction.onabort = () => reject(transaction.error);
    transaction.onerror = () => reject(transaction.error);
  });
}

function restore() {
  return storage("readonly", store => {
    const pack = store.get("pack");
    const cursor = store.get("cursor");
    return () => ({ pack: pack.result, cursor: cursor.result });
  });
}

function save(pack) {
  return storage("readwrite", store => {
    store.put(pack, "pack");
    store.put(0, "cursor");
    return () => undefined;
  });
}

function message(text) {
  const box = byId("status");
  box.textContent = text;
  box.hidden = !text;
}

function append(parent, tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  parent.append(node);
  return node;
}

function distance(parent, value, label) {
  append(parent, "strong", "", value === null ? "—" : kmFormat.format(value));
  append(parent, "small", "", label);
}

function bearing(value) {
  return String((Math.round(value) % 360 + 360) % 360).padStart(3, "0") + "°";
}

function selectNote(index, scroll = false, persist = true) {
  if (!cards.length) return;
  const target = Math.min(cards.length - 1, Math.max(0, Number.isInteger(index) ? index : 0));
  cards[active]?.removeAttribute("aria-current");
  active = target;
  cards[active].setAttribute("aria-current", "true");
  prev.disabled = active === 0;
  next.disabled = active === cards.length - 1;
  count.textContent = `Nota ${active + 1} di ${cards.length}`;
  if (scroll) cards[active].scrollIntoView({ block: "start" });
  if (persist) storage("readwrite", store => {
    store.put(target, "cursor");
    return () => undefined;
  }).catch(() => message("Non è stato possibile salvare la posizione tra le note."));
}

async function loadIcon(blob) {
  const url = URL.createObjectURL(blob);
  const image = new Image();
  image.src = url;
  await image.decode().catch(() => {});
  return { url, aspect: image.naturalWidth / image.naturalHeight || 1 };
}

function loadIcons(pack) {
  return Promise.all([...pack.icons].map(async ([name, blob]) => [name, await loadIcon(blob)]));
}

function render(pack, entries, cursor = 0) {
  for (const asset of iconAssets.values()) URL.revokeObjectURL(asset.url);
  iconAssets = new Map(entries);
  const fragment = document.createDocumentFragment();
  cards = pack.notes.map((note, index) => {
    const card = append(fragment, "article", "note");
    card.addEventListener("click", () => selectNote(index));
    const metrics = append(card, "div", "metrics");
    append(metrics, "p", "note-num", `Nota ${number(note.num) ?? index + 1}`);
    distance(metrics, number(note.prog, note.km_prog), "km totali");
    distance(metrics, number(note.parz, note.km_parz), "km parziali");
    card.append(drawTulip(pack.notes, index, iconAssets));
    const details = append(card, "div");
    const capHeader = number(note.cap_hdr);
    const capLength = number(note.cap_km);
    const cap = number(note.cap, note.cap_small, note.cap_hdr);
    if (capHeader !== null && capLength !== null) {
      append(details, "p", "cap cap-instruction", `CAP ${bearing(capHeader)} · ${kmFormat.format(capLength)} km`);
    }
    append(details, "p", "description", note.desc || note.testo || "");
    if (!note.hide_cap_btm && cap !== null) append(details, "p", "cap", `CAP ${bearing(cap)}`);
    return card;
  });
  notesNode.replaceChildren(fragment);
  byId("title").textContent = pack.title;
  byId("welcome").hidden = true;
  byId("route").hidden = false;
  byId("controls").hidden = false;
  selectNote(cursor, cursor > 0, false);
}

async function startOffline() {
  const offline = byId("offline");
  if (!("serviceWorker" in navigator)) {
    offline.textContent = "Uso offline non disponibile su questo indirizzo.";
    return;
  }
  const timer = setTimeout(() => {
    if (!navigator.serviceWorker.controller) offline.textContent = "Preparazione offline in corso. Tieni aperta l’app.";
  }, 4000);
  try {
    await navigator.serviceWorker.register("./sw.js");
    await navigator.serviceWorker.ready;
    offline.textContent = "Pronto per l’uso offline";
  } catch {
    offline.textContent = "Preparazione offline fallita. Riapri l’app con internet.";
  } finally {
    clearTimeout(timer);
  }
}

input.disabled = true;
startOffline();
(async () => {
  try {
    database = await openDatabase();
    const { pack, cursor } = await restore();
    if (pack) render(pack, await loadIcons(pack), cursor);
    input.disabled = false;
  } catch {
    message("Impossibile accedere allo spazio per salvare il giro su questo dispositivo.");
  }
})();

input.addEventListener("change", async () => {
  const file = input.files[0];
  if (!file || loading) return;
  loading = true;
  input.disabled = true;
  message("Apertura del roadbook…");
  try {
    const pack = await readPack(file);
    const entries = await loadIcons(pack);
    try {
      await save(pack);
    } catch (error) {
      for (const [, asset] of entries) URL.revokeObjectURL(asset.url);
      throw error;
    }
    render(pack, entries);
    window.scrollTo(0, 0);
    message("");
  } catch (error) {
    message(error?.name === "QuotaExceededError"
      ? "Spazio insufficiente per salvare il roadbook."
      : (error?.message || "Impossibile aprire il pack."));
  } finally {
    input.value = "";
    input.disabled = false;
    loading = false;
  }
});
prev.addEventListener("click", () => selectNote(active - 1, true));
next.addEventListener("click", () => selectNote(active + 1, true));
