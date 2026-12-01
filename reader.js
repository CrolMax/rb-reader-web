import { readPack } from "./pack.js";
import { drawTulip, number } from "./tulip.js";
import { distanceToNote, isApproaching, notePosition, validationCsv, VALIDATION_RADIUS } from "./validation.js";

const byId = id => document.getElementById(id);
const input = byId("pack");
const prev = byId("prev");
const next = byId("next");
const gps = byId("gps");
const gpsStatus = byId("gps-status");
const validate = byId("validate");
const csv = byId("csv");
const count = byId("count");
const notesNode = byId("notes");
const kmFormat = new Intl.NumberFormat("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

let database;
let cards = [];
let iconAssets = new Map();
let active = 0;
let loading = false;
let validating = false;
let positions = [];
let validationLabels = [];
let run = { id: null, rows: [] };
let gpsEnabled = false;
let watchId = null;
let locationFix = null;
let gpsError = "";
let validationFeedback = "";
let fixTimer;
let nearIndex = -1;
const FIX_AGE_MS = 15000;
const GPS_OPTIONS = { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 };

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
    const savedRun = store.get("validation");
    return () => ({ pack: pack.result, cursor: cursor.result, savedRun: savedRun.result });
  });
}

function save(pack, newRun) {
  return storage("readwrite", store => {
    store.put(pack, "pack");
    store.put(0, "cursor");
    store.put(newRun, "validation");
    return () => undefined;
  });
}

function saveValidation(row, target) {
  const expectedId = run.id;
  return storage("readwrite", store => {
    let updated = null;
    const request = store.get("validation");
    request.onsuccess = () => {
      const current = request.result ?? { id: null, rows: [] };
      if (current.id !== expectedId) return;
      if ((current.rows.at(-1)?.index ?? -1) >= row.index) {
        updated = { run: current, added: false };
        return;
      }
      const nextRun = { id: current.id, rows: [...current.rows, row] };
      store.put(nextRun, "validation");
      store.put(target, "cursor");
      updated = { run: nextRun, added: true };
    };
    return () => updated;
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
  if (!cards.length || (persist && (loading || validating))) return;
  const target = Math.min(cards.length - 1, Math.max(0, Number.isInteger(index) ? index : 0));
  validationFeedback = "";
  cards[active]?.removeAttribute("aria-current");
  active = target;
  cards[active].setAttribute("aria-current", "true");
  count.textContent = `Nota ${active + 1} di ${cards.length}`;
  if (scroll) cards[active].scrollIntoView({ block: "start" });
  refreshControls();
  if (persist) storage("readwrite", store => {
    store.put(target, "cursor");
    return () => undefined;
  }).catch(() => message("Non è stato possibile salvare la posizione tra le note."));
}

function markConfirmed() {
  for (const row of run.rows) {
    const card = cards[row.index];
    if (!card) continue;
    card.dataset.validation = "confirmed";
    validationLabels[row.index].hidden = false;
  }
}

function refreshControls() {
  if (!cards.length) return;
  const nextIndex = (run.rows.at(-1)?.index ?? -1) + 1;
  const busy = loading || validating;
  prev.disabled = busy || active === 0;
  next.disabled = busy || active === cards.length - 1;
  validate.disabled = busy || active < nextIndex || !positions[active];
  csv.disabled = busy || !run.rows.length;
  gps.disabled = busy;
  gps.setAttribute("aria-pressed", String(gpsEnabled));
  gps.textContent = gpsEnabled ? "Ferma GPS" : "Avvia GPS";

  if (cards[nearIndex]?.dataset.validation === "near") delete cards[nearIndex].dataset.validation;
  nearIndex = -1;
  const target = positions[nextIndex];
  if (locationFix && target) {
    const meters = distanceToNote(locationFix, target);
    if (isApproaching(locationFix, target, positions[nextIndex - 1], meters)) {
      nearIndex = nextIndex;
      cards[nextIndex].dataset.validation = "near";
    }
  }

  let status = "Avvia il GPS per la prova sul campo.";
  if (validating) status = "Convalida in corso…";
  else if (validationFeedback) status = validationFeedback;
  else if (nextIndex >= cards.length) status = "Giro concluso.";
  else if (!positions[active]) status = "Questa nota non ha coordinate GPS.";
  else if (gpsError) status = gpsError;
  else if (locationFix) {
    const meters = Math.round(distanceToNote(locationFix, positions[active]));
    status = `Nota ${active + 1} a ${meters} m · precisione ±${Math.round(locationFix.accuracy)} m`;
  } else if (gpsEnabled) status = "In attesa della posizione GPS…";
  if (gpsStatus.textContent !== status) gpsStatus.textContent = status;
}

function receiveFix(position) {
  const { latitude, longitude, accuracy } = position.coords;
  clearTimeout(fixTimer);
  locationFix = { lat: latitude, lon: longitude, accuracy };
  gpsError = "";
  fixTimer = setTimeout(() => {
    locationFix = null;
    refreshControls();
  }, FIX_AGE_MS);
  refreshControls();
}

function loseFix(error) {
  clearTimeout(fixTimer);
  locationFix = null;
  gpsError = error.code === 1
    ? "Consenti l’accesso alla posizione per convalidare."
    : "Posizione GPS non disponibile. Riprova all’aperto.";
  if (error.code === 1) {
    stopWatch();
    gpsEnabled = false;
  }
  refreshControls();
}

function startWatch() {
  if (watchId !== null || !gpsEnabled || document.hidden) return;
  gpsError = "";
  watchId = navigator.geolocation.watchPosition(receiveFix, loseFix, GPS_OPTIONS);
}

function stopWatch() {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  clearTimeout(fixTimer);
  locationFix = null;
}

function enableGps() {
  if (!navigator.geolocation) {
    gpsError = "GPS non disponibile in questo browser.";
    refreshControls();
    return false;
  }
  gpsEnabled = true;
  startWatch();
  refreshControls();
  return true;
}

function currentFix() {
  if (locationFix) return Promise.resolve(locationFix);
  return new Promise(resolve => {
    navigator.geolocation.getCurrentPosition(position => {
      receiveFix(position);
      resolve(locationFix);
    }, error => {
      loseFix(error);
      resolve(null);
    }, GPS_OPTIONS);
  });
}

async function validateNote() {
  const index = active;
  const target = positions[index];
  if (!target || loading || validating || (run.rows.at(-1)?.index ?? -1) >= index) return;
  if (!enableGps()) return;
  validating = true;
  input.disabled = true;
  message("");
  validationFeedback = "";
  refreshControls();
  try {
    const fix = await currentFix();
    if (!fix) return;
    const meters = distanceToNote(fix, target);
    if (meters > VALIDATION_RADIUS) {
      validationFeedback = "Troppo lontano. Avvicinati entro 100 m dalla nota.";
      return;
    }
    const following = Math.min(index + 1, cards.length - 1);
    const result = await saveValidation({
      index,
      note: Number(cards[index].dataset.note),
      time: new Date().toISOString(),
      distance: meters,
      accuracy: fix.accuracy
    }, following);
    if (!result) {
      validationFeedback = "Il giro è cambiato in un’altra scheda. Riapri la webapp.";
      return;
    }
    run = result.run;
    markConfirmed();
    if (result.added) {
      selectNote(following, true, false);
      if (index === cards.length - 1) validationFeedback = "Ultima nota convalidata. Giro concluso.";
    } else {
      validationFeedback = "Questa nota è già stata superata in un’altra scheda.";
    }
  } catch {
    validationFeedback = "Impossibile salvare la convalida. Riprova.";
  } finally {
    validating = false;
    input.disabled = false;
    refreshControls();
  }
}

async function exportCsv() {
  const file = new File([validationCsv(run.rows)], "rb-reader-prova.csv", { type: "text/csv" });
  const share = { files: [file] };
  if (navigator.canShare?.(share)) {
    try {
      await navigator.share(share);
      return;
    } catch (error) {
      if (error.name === "AbortError") return;
    }
  }
  const url = URL.createObjectURL(file);
  const link = append(document.body, "a");
  link.href = url;
  link.download = file.name;
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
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
  positions = pack.notes.map(notePosition);
  validationLabels = [];
  nearIndex = -1;
  cards = pack.notes.map((note, index) => {
    const card = append(fragment, "article", "note");
    card.addEventListener("click", () => selectNote(index));
    const metrics = append(card, "div", "metrics");
    const noteNumber = number(note.num) ?? index + 1;
    card.dataset.note = String(noteNumber);
    append(metrics, "p", "note-num", `Nota ${noteNumber}`);
    distance(metrics, number(note.prog, note.km_prog), "km totali");
    distance(metrics, number(note.parz, note.km_parz), "km parziali");
    const label = append(metrics, "span", "note-validation", "Convalidata");
    label.hidden = true;
    validationLabels.push(label);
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
  markConfirmed();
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
    const { pack, cursor, savedRun } = await restore();
    if (savedRun) run = savedRun;
    if (pack) render(pack, await loadIcons(pack), cursor);
    input.disabled = false;
  } catch {
    message("Impossibile accedere allo spazio per salvare il giro su questo dispositivo.");
  }
})();

input.addEventListener("change", async () => {
  const file = input.files[0];
  if (!file || loading || validating) return;
  loading = true;
  input.disabled = true;
  message("Apertura del roadbook…");
  refreshControls();
  try {
    const pack = await readPack(file);
    const entries = await loadIcons(pack);
    try {
      const newRun = { id: crypto.randomUUID(), rows: [] };
      await save(pack, newRun);
      run = newRun;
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
    refreshControls();
  }
});
prev.addEventListener("click", () => selectNote(active - 1, true));
next.addEventListener("click", () => selectNote(active + 1, true));
validate.addEventListener("click", validateNote);
csv.addEventListener("click", exportCsv);
gps.addEventListener("click", () => {
  validationFeedback = "";
  if (!gpsEnabled) {
    enableGps();
    return;
  }
  gpsEnabled = false;
  gpsError = "";
  stopWatch();
  refreshControls();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopWatch();
  else startWatch();
  refreshControls();
});
