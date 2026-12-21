import { readPack } from "./pack.js";
import { drawTulip, number } from "./tulip.js";
import { playApproach, playConfirmation, unlockAudio } from "./audio.js";
import { bearingToNote, csvNotes, distanceToNote, isApproaching, notePosition, validationCsv, VALIDATION_RADIUS } from "./validation.js";
import QRCode from "./qr-code.js";

const byId = id => document.getElementById(id);
const header = document.querySelector("header");
const input = byId("pack");
const offline = byId("offline");
const gps = byId("gps");
const gpsStatus = byId("gps-status");
const csv = byId("csv");
const csvNotice = byId("csv-notice");
const csvStatus = byId("csv-status");
const count = byId("count");
const notesNode = byId("notes");
const remote = byId("remote");
const remoteSetup = byId("remote-setup");
const remoteHelp = byId("remote-help");
const remoteOff = byId("remote-off");
const remoteReturn = byId("remote-return");
const runSetup = byId("run-setup");
const runCrew = byId("run-crew");
const startReader = byId("start-reader");
const startFeedback = byId("start-feedback");
const resumePack = byId("resume-pack");
const pickPack = byId("pick-pack");
const navigation = byId("navigation");
const qrButton = byId("show-qr");
const qrDialog = byId("ranking-qr");
const kmFormat = new Intl.NumberFormat("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

let database;
let cards = [];
let iconAssets = new Map();
let active = 0;
const REMOTE_CALIBRATION = "rb-reader-remote";
let remoteAnchor = readRemoteCalibration();
let remoteReturnFrame = 0;
let loading = false;
let validating = false;
let positions = [];
let csvRoute = [];
let routeTitle = "";
let savedSession = null;
let resumedTrip = 0;
let headingFix = null;
let travelBearing = null;
let csvStatusTimer;
let trip = 0;
let tripFix = null;
let tripInterrupted = false;
let tripTarget = -1;
let wasNear = false;
let extraStart = null;
let peakSpeed = 0;
let validationLabels = [];
let run = { id: null, rows: [] };
let gpsEnabled = false;
let screenLock = null;
let requestingScreenLock = false;
let watchId = null;
let locationFix = null;
let gpsError = "";
let validationFeedback = "";
let fixTimer;
let pendingIndex = -1;
let followingWarningIndex = -1;
let lastApproachSound = -1;
const FIX_AGE_MS = 15000;
const GPS_OPTIONS = { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 };

function readRemoteCalibration() {
  try {
    const saved = JSON.parse(localStorage.getItem(REMOTE_CALIBRATION));
    if (saved?.width === window.innerWidth && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      return saved;
    }
  } catch {
    // The remote can still be calibrated for the current page.
  }
  return null;
}

function saveRemoteCalibration(anchor) {
  remoteAnchor = anchor;
  remote.setAttribute("aria-pressed", String(Boolean(anchor)));
  try {
    if (anchor) localStorage.setItem(REMOTE_CALIBRATION, JSON.stringify(anchor));
    else localStorage.removeItem(REMOTE_CALIBRATION);
  } catch {
    // Keep using the calibration for the current page.
  }
}

function selectCrew() {
  runCrew.value = "";
  runSetup.returnValue = "";
  runSetup.showModal();
  return new Promise(resolve => {
    runSetup.addEventListener("close", () => {
      if (runSetup.returnValue === "start") resolve(runCrew.value);
      else if (runSetup.returnValue === "skip") resolve("");
      else resolve(null);
    }, { once: true });
  });
}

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
    const savedTrip = store.get("navigation-trip");
    return () => ({ pack: pack.result, cursor: cursor.result, savedRun: savedRun.result, savedTrip: savedTrip.result });
  });
}

function save(pack, newRun) {
  return storage("readwrite", store => {
    store.put(pack, "pack");
    store.put(0, "cursor");
    store.put(newRun, "validation");
    store.delete("navigation-trip");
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
      const nextRun = {
        ...current,
        startedAt: current.startedAt || current.rows[0]?.time || row.time,
        rows: [...current.rows, row]
      };
      store.put(nextRun, "validation");
      store.put(target, "cursor");
      store.delete("navigation-trip");
      updated = { run: nextRun, added: true };
    };
    return () => updated;
  });
}

function message(text) {
  if (startReader.open) {
    startFeedback.textContent = text;
    startFeedback.hidden = !text;
  }
  const box = byId("status");
  box.textContent = text;
  box.hidden = !text;
}

function csvReady(show = true) {
  clearTimeout(csvStatusTimer);
  csvNotice.hidden = !show;
  csvStatus.textContent = show ? "Cerca il CSV in Download." : "";
  if (show) csvStatusTimer = setTimeout(() => csvReady(false), 7000);
}

function append(parent, tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  parent.append(node);
  return node;
}

function distance(parent, value, label) {
  const field = append(parent, "strong", "", value === null ? "—" : kmFormat.format(value));
  field.setAttribute("aria-label", `${label}: ${field.textContent}`);
}

function bearing(value) {
  return String((Math.round(value) % 360 + 360) % 360).padStart(3, "0") + "°";
}

function remotePoint() {
  const viewport = window.visualViewport;
  return {
    x: (viewport?.offsetLeft ?? 0) + remoteAnchor.x,
    y: (viewport?.offsetTop ?? 0) + remoteAnchor.y
  };
}

function remoteNoteY(y) {
  const viewport = window.visualViewport;
  const bottom = (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight);
  const top = header.getBoundingClientRect().bottom + 24;
  return Math.max(top, Math.min(y, bottom - navigation.offsetHeight - 24));
}

function remoteNoteIndex() {
  const pending = nextValidationIndex();
  return active >= pending && positions[active] ? active : pending;
}

function isNearCardMiddle(box, y) {
  return y >= box.top + 8 && y < box.bottom - 8;
}

function updateRemoteReturn() {
  remoteReturnFrame = 0;
  const index = remoteNoteIndex();
  const card = cards[index];
  if (!remoteAnchor || !card || loading || validating || remoteSetup.open) {
    remoteReturn.hidden = true;
    return;
  }
  const { x, y } = remotePoint();
  const box = card.getBoundingClientRect();
  const direct = x >= box.left && x < box.right &&
    y > header.getBoundingClientRect().bottom && y < navigation.getBoundingClientRect().top &&
    isNearCardMiddle(box, y);
  const visible = x >= 0 && x < window.innerWidth && y >= 0 && y < window.innerHeight;
  const label = isNearCardMiddle(box, remoteNoteY(y)) && positions[index] ? "Convalida nota" : "Torna alla nota";
  remoteReturn.style.left = `${Math.max(77, Math.min(x, window.innerWidth - 77))}px`;
  remoteReturn.style.top = `${Math.max(40, Math.min(y, window.innerHeight - 40))}px`;
  if (remoteReturn.textContent !== label) remoteReturn.firstElementChild.textContent = label;
  remoteReturn.hidden = !visible || direct;
}

function scheduleRemoteReturn() {
  if (!remoteReturnFrame && remoteAnchor) remoteReturnFrame = requestAnimationFrame(updateRemoteReturn);
}

function alignRemoteNote() {
  const card = cards[active];
  if (remoteAnchor === null || !card) return;
  const y = remoteNoteY(remotePoint().y);
  const listTop = notesNode.getBoundingClientRect().top + window.scrollY;
  const firstHeight = cards[0].offsetHeight;
  const lastHeight = cards.at(-1).offsetHeight;
  notesNode.style.paddingTop = `${Math.max(0, Math.ceil(y - listTop - firstHeight / 2))}px`;
  notesNode.style.paddingBottom = `${Math.max(0, Math.ceil(window.innerHeight - y - lastHeight / 2))}px`;
  const box = card.getBoundingClientRect();
  window.scrollTo(0, Math.round(window.scrollY + box.top + box.height / 2 - y));
  scheduleRemoteReturn();
}

function selectNote(index, scroll = false, persist = true) {
  if (!cards.length || (persist && (loading || validating))) return;
  const target = Math.min(cards.length - 1, Math.max(0, Number.isInteger(index) ? index : 0));
  validationFeedback = "";
  cards[active]?.removeAttribute("aria-current");
  active = target;
  cards[active].setAttribute("aria-current", "true");
  count.textContent = `Nota ${active + 1} di ${cards.length}`;
  refreshControls();
  if (scroll) {
    if (remoteAnchor !== null) alignRemoteNote();
    else {
      cards[active].style.scrollMarginTop = `${header.offsetHeight + 8}px`;
      cards[active].scrollIntoView({ block: "start" });
    }
  }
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

function nextValidationIndex() {
  return (run.rows.at(-1)?.index ?? -1) + 1;
}

function tapNote(index) {
  const pending = nextValidationIndex();
  if (index >= pending && (index === pending || index === active) && positions[index]) {
    void validateNote(index);
  } else {
    selectNote(index);
  }
}

function nearNote(index) {
  const target = positions[index];
  return Boolean(locationFix && target && isApproaching(
    locationFix, target, positions[index - 1], distanceToNote(locationFix, target)
  ));
}

function refreshControls() {
  if (!cards.length) return;
  scheduleRemoteReturn();
  const nextIndex = nextValidationIndex();
  const busy = loading || validating;
  csv.disabled = busy || !run.rows.length;
  qrButton.hidden = nextIndex < cards.length;
  qrButton.disabled = busy;
  byId("new-pack").disabled = busy;
  updateNavigation(nextIndex);
  gps.disabled = busy;
  gps.setAttribute("aria-pressed", String(gpsEnabled));
  gps.textContent = gpsEnabled ? "Ferma GPS" : "Avvia GPS";

  for (const index of [pendingIndex, followingWarningIndex]) {
    const card = cards[index];
    if (card && card.dataset.validation !== "confirmed") delete card.dataset.validation;
  }
  pendingIndex = nextIndex;
  followingWarningIndex = -1;
  let approachIndex = -1;
  const pending = cards[pendingIndex];
  if (pending) {
    const near = nearNote(nextIndex);
    const expectedKm = csvRoute[nextIndex]?.parz;
    // Measure overrun from the previous confirmed note, as in Reader Android.
    const lateMeters = expectedKm == null ? 0
      : Math.round(resumedTrip + trip) - Math.round(expectedKm * 1000);
    const missed = !near && lateMeters > 30;
    pending.dataset.validation = near ? "near" : missed ? "missed"
      : lateMeters > 10 ? "late" : "next";
    if (near) approachIndex = nextIndex;
    if (missed && cards[nextIndex + 1] && nearNote(nextIndex + 1)) {
      followingWarningIndex = nextIndex + 1;
      cards[followingWarningIndex].dataset.validation = "near";
      approachIndex = followingWarningIndex;
    }
  }
  if (approachIndex !== lastApproachSound) {
    lastApproachSound = -1;
    if (approachIndex >= 0 && !busy && playApproach()) lastApproachSound = approachIndex;
  }

  let status = "";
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
  gpsStatus.hidden = !status;
  offline.hidden = Boolean(status);
}

function updateNavigation(nextIndex) {
  const fix = locationFix;
  const last = run.rows.at(-1);
  const partial = (resumedTrip + trip) / 1000;
  const total = (last ? csvRoute[last.index]?.prog ?? 0 : 0) + partial;
  byId("odo-total").textContent = kmFormat.format(total);
  byId("odo-partial").textContent = kmFormat.format(partial);
  byId("gps-bearing").textContent = fix && travelBearing !== null ? bearing(travelBearing) : "—";
  const speed = Number.isFinite(fix?.speed) && fix.speed >= 0 ? Math.round(fix.speed * 3.6) : "—";
  const leg = nextIndex < cards.length ? csvRoute[nextIndex] : null;
  const cap = leg?.capBearing != null;
  navigation.classList.toggle("cap-mode", cap);
  byId("gps-line").hidden = cap;
  byId("cap-line").hidden = !cap;
  if (cap) {
    byId("cap-bearing").textContent = bearing(leg.capBearing);
    byId("cap-speed").textContent = `${speed} km/h`;
    const remaining = fix && leg.cap ? distanceToNote(fix, leg.cap)
      : leg.capKm !== null ? Math.max(0, leg.capKm - partial) * 1000 : null;
    byId("cap-distance").textContent = remaining === null ? "—" : `${Math.round(remaining)} m`;
    const arrow = byId("cap-arrow");
    const target = fix && leg.cap ? bearingToNote(fix, leg.cap) : leg.capBearing;
    const hasDirection = fix && travelBearing !== null && remaining !== 0;
    arrow.hidden = !hasDirection;
    byId("cap-no-heading").hidden = hasDirection;
    arrow.style.transform = hasDirection ? `rotate(${target - travelBearing}deg)` : "";
  } else {
    byId("gps-lat").textContent = fix ? fix.lat.toFixed(5) : "—";
    byId("gps-lon").textContent = fix ? fix.lon.toFixed(5) : "—";
    byId("gps-speed").textContent = speed;
  }
}

function saveNavigationTrip() {
  const id = run.id;
  const index = run.rows.at(-1)?.index;
  const meters = resumedTrip + trip;
  void storage("readwrite", store => {
    const request = store.get("validation");
    request.onsuccess = () => {
      if (request.result?.id === id && request.result?.rows.at(-1)?.index === index) {
        store.put(meters, "navigation-trip");
      }
    };
    return () => undefined;
  }).catch(() => {});
}

function receiveFix(position) {
  const { latitude, longitude, accuracy, speed, heading } = position.coords;
  clearTimeout(fixTimer);
  locationFix = { lat: latitude, lon: longitude, accuracy, speed };
  if (accuracy <= 25) {
    const moved = headingFix && distanceToNote(headingFix, locationFix) >= 5;
    if (Number.isFinite(heading) && heading >= 0) travelBearing = heading;
    else if (moved) travelBearing = bearingToNote(headingFix, locationFix);
    if (!headingFix || moved) headingFix = locationFix;
  }
  const pending = nextValidationIndex();
  if (positions[pending]) {
    if (pending !== tripTarget) {
      tripTarget = pending;
      wasNear = false;
      extraStart = null;
    }
    const near = distanceToNote(locationFix, positions[pending]) <= VALIDATION_RADIUS;
    if (!near && wasNear) extraStart ??= trip;
    wasNear ||= near;
    if (run.rows.length && accuracy <= 25) {
      const meters = tripFix ? distanceToNote(tripFix, locationFix) : 0;
      if (!tripFix || meters >= 5) {
        trip += meters;
        tripFix = locationFix;
        if (meters > 0) saveNavigationTrip();
      }
    }
    if (Number.isFinite(speed)) peakSpeed = Math.max(peakSpeed, speed * 3.6);
  }
  gpsError = "";
  fixTimer = setTimeout(() => {
    locationFix = null;
    interruptTrip();
    refreshControls();
  }, FIX_AGE_MS);
  refreshControls();
}

function loseFix(error) {
  clearTimeout(fixTimer);
  locationFix = null;
  interruptTrip();
  gpsError = error.code === 1
    ? "Consenti l’accesso alla posizione per convalidare."
    : "Posizione GPS non disponibile. Riprova all’aperto.";
  if (error.code === 1) {
    stopWatch();
    gpsEnabled = false;
    void updateScreenLock();
  }
  refreshControls();
}

function interruptTrip() {
  tripFix = null;
  headingFix = null;
  travelBearing = null;
  tripInterrupted ||= run.rows.length > 0;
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
  interruptTrip();
}

function needsScreenLock() {
  return gpsEnabled && !document.hidden && nextValidationIndex() < cards.length;
}

async function updateScreenLock() {
  if (!needsScreenLock()) {
    const lock = screenLock;
    screenLock = null;
    if (lock && !lock.released) await lock.release().catch(() => {});
    return;
  }
  if (!navigator.wakeLock || (screenLock && !screenLock.released) || requestingScreenLock) return;
  requestingScreenLock = true;
  try {
    const lock = await navigator.wakeLock.request("screen");
    if (!needsScreenLock()) {
      await lock.release();
      return;
    }
    screenLock = lock;
    lock.addEventListener("release", () => {
      if (screenLock === lock) screenLock = null;
    }, { once: true });
  } catch {
    // The browser or system can decline a screen wake lock.
  } finally {
    requestingScreenLock = false;
  }
}

function enableGps() {
  if (!navigator.geolocation) {
    gpsError = "GPS non disponibile in questo browser.";
    refreshControls();
    return false;
  }
  gpsEnabled = true;
  startWatch();
  void updateScreenLock();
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

async function validateNote(index) {
  const target = positions[index];
  if (!target || loading || validating || index < nextValidationIndex()) return;
  if (!enableGps()) return;
  if (index !== active) selectNote(index, false, false);
  validating = true;
  input.disabled = true;
  message("");
  validationFeedback = "";
  refreshControls();
  let finishedNow = false;
  try {
    const fix = await currentFix();
    if (!fix) return;
    const meters = distanceToNote(fix, target);
    if (meters > VALIDATION_RADIUS) {
      validationFeedback = "Troppo lontano. Avvicinati entro 100 m dalla nota.";
      return;
    }
    const following = Math.min(index + 1, cards.length - 1);
    const report = csvRoute[index];
    const closedLimit = csvRoute[index - 1]?.speedLimit;
    const overSpeed = report.limit === "END" && closedLimit !== null && closedLimit !== undefined
      ? Math.max(0, Math.floor(peakSpeed - closedLimit)) : 0;
    const result = await saveValidation({
      index,
      note: Number(cards[index].dataset.note),
      time: new Date().toISOString(),
      distance: meters,
      lat: fix.lat,
      lon: fix.lon,
      trip: index === 0 ? 0 : (run.rows.length && !tripInterrupted ? Math.round(trip) : null),
      extra: index === tripTarget && extraStart !== null ? Math.round(trip - extraStart) : 0,
      capDistance: report.cap ? Math.trunc(distanceToNote(fix, report.cap)) : 0,
      limit: overSpeed ? `END!@${peakSpeed.toFixed(1)}` : report.limit,
      speedPenalty: overSpeed * 10
    }, following);
    if (!result) {
      validationFeedback = "Il giro è cambiato in un’altra scheda. Riapri la webapp.";
      return;
    }
    run = result.run;
    if (nextValidationIndex() >= cards.length) void updateScreenLock();
    markConfirmed();
    if (result.added) {
      playConfirmation();
      trip = 0;
      resumedTrip = 0;
      tripFix = fix.accuracy <= 25 ? fix : null;
      tripInterrupted = false;
      if (report.speedLimit !== closedLimit || index !== tripTarget) peakSpeed = 0;
      const focusOnNote = document.activeElement === cards[index];
      selectNote(following, true, false);
      if (focusOnNote) cards[following].focus({ preventScroll: true });
      if (index === cards.length - 1) {
        validationFeedback = "Ultima nota convalidata. Giro concluso.";
        finishedNow = true;
      }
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
  if (finishedNow) {
    try {
      exportCsv();
      csvReady();
    } catch {
      message("Avvio del download non riuscito. Riprova con Scarica CSV.");
    }
    showRankingQr();
  }
}

function exportCsv() {
  if (!run.rows.length) return;
  const name = routeTitle.replace(/[<>:"/\\|?*\p{Cc}]/gu, "_").trim().slice(0, 100) || "Roadbook";
  const contents = validationCsv(run, csvRoute);
  const meta = contents.split("\n", 1)[0];
  const team = meta.slice(0, 3);
  const date = meta.slice(7, 9) + meta.slice(5, 7) + meta.slice(3, 5);
  const time = meta.slice(9, 15);
  const url = URL.createObjectURL(new Blob([contents], { type: "text/csv" }));
  const link = append(document.body, "a");
  link.href = url;
  link.download = `RB_Web_${name}_T${team}_20${date}-${time}.csv`;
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

function render(pack, entries, cursor = 0, savedTrip = 0) {
  for (const asset of iconAssets.values()) URL.revokeObjectURL(asset.url);
  iconAssets = new Map(entries);
  const fragment = document.createDocumentFragment();
  positions = pack.notes.map(notePosition);
  csvRoute = csvNotes(pack.notes);
  routeTitle = pack.title;
  trip = 0;
  resumedTrip = Number.isFinite(savedTrip) && savedTrip >= 0 ? savedTrip : 0;
  tripFix = null;
  tripInterrupted = run.rows.length > 0;
  tripTarget = -1;
  wasNear = false;
  extraStart = null;
  peakSpeed = 0;
  csvReady(false);
  validationLabels = [];
  pendingIndex = -1;
  followingWarningIndex = -1;
  lastApproachSound = -1;
  cards = pack.notes.map((note, index) => {
    const card = append(fragment, "article", "note");
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.addEventListener("click", () => {
      card.blur();
      tapNote(index);
    });
    card.addEventListener("keydown", event => {
      if (event.key !== " ") return;
      event.preventDefault();
      if (!event.repeat && !event.isComposing) {
        enableSounds(event);
        tapNote(index);
      }
    });
    const metrics = append(card, "div", "metrics");
    const partialKm = csvRoute[index].parz;
    if ((partialKm ?? 0) <= 0.25) metrics.classList.add("metrics-close");
    const noteNumber = number(note.num) ?? index + 1;
    card.dataset.note = String(noteNumber);
    const badge = append(metrics, "p", "note-num", String(noteNumber));
    badge.setAttribute("aria-label", `Nota ${noteNumber}`);
    distance(metrics, number(note.prog, note.km_prog), "km totali");
    distance(metrics, partialKm, "km parziali");
    const cap = number(note.cap, note.cap_small, note.cap_hdr);
    if (!note.hide_cap_btm && cap !== null) append(metrics, "p", "cap-small", bearing(cap));
    const label = append(metrics, "span", "note-validation", "Convalidata");
    label.hidden = true;
    validationLabels.push(label);
    card.append(drawTulip(pack.notes, index, iconAssets));
    const details = append(card, "div");
    const capHeader = number(note.cap_hdr);
    const capLength = number(note.cap_km);
    if (capHeader !== null && capLength !== null) {
      append(details, "p", "cap-instruction", `CAP ${bearing(capHeader)} · ${kmFormat.format(capLength)} km`);
    }
    append(details, "p", "description", note.desc || note.testo || "");
    return card;
  });
  notesNode.replaceChildren(fragment);
  byId("title").textContent = pack.title;
  byId("crew").hidden = !run.crew;
  byId("crew").textContent = run.crew ? `Equipaggio ${run.crew}` : "";
  byId("route").hidden = false;
  byId("trip-bar").hidden = false;
  navigation.hidden = false;
  markConfirmed();
  selectNote(cursor, cursor > 0 || remoteAnchor !== null, false);
  void updateScreenLock();
}

async function startOffline() {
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

function choosePack(session) {
  savedSession = session;
  const hasPack = Boolean(session?.pack);
  byId("start-title").textContent = hasPack ? "RB Reader Web" : "Apri un roadbook";
  byId("saved-title").textContent = hasPack ? session.pack.title : "";
  byId("saved-title").hidden = !hasPack;
  resumePack.hidden = !hasPack;
  pickPack.textContent = hasPack ? "NEW" : "Carica ZIP";
  if (!startReader.open) startReader.showModal();
}

startReader.addEventListener("cancel", event => event.preventDefault());
pickPack.addEventListener("click", () => input.click());
byId("new-pack").addEventListener("click", () => input.click());
resumePack.addEventListener("click", async () => {
  resumePack.disabled = pickPack.disabled = true;
  try {
    const { pack, cursor, savedRun, savedTrip } = savedSession;
    const entries = await loadIcons(pack);
    if (savedRun) run = savedRun;
    startReader.close();
    message("");
    render(pack, entries, cursor, savedTrip);
  } catch {
    choosePack(savedSession);
    message("Impossibile riprendere il giro salvato.");
  } finally {
    resumePack.disabled = pickPack.disabled = false;
  }
});

function showRankingQr() {
  if (!run.rows.length || nextValidationIndex() < cards.length || qrDialog.open) return;
  const meta = validationCsv(run, csvRoute).split("\n", 1)[0];
  const qr = new QRCode(-1, 0); // Error correction M, as in Android.
  qr.addData(meta);
  qr.make();
  const canvas = byId("qr-image");
  const size = qr.getModuleCount();
  const scale = 8;
  const margin = 4;
  canvas.width = canvas.height = (size + margin * 2) * scale;
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#000";
  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      if (qr.isDark(row, column)) {
        context.fillRect((column + margin) * scale, (row + margin) * scale, scale, scale);
      }
    }
  }
  const save = byId("save-qr");
  save.href = canvas.toDataURL("image/png");
  save.download = `RB_Web_QR_T${meta.slice(0, 3)}_20${meta.slice(7, 9)}${meta.slice(5, 7)}${meta.slice(3, 5)}-${meta.slice(9, 15)}.png`;
  qrDialog.showModal();
}

qrButton.addEventListener("click", showRankingQr);

const standalone = navigator.standalone || matchMedia("(display-mode: standalone)").matches;
byId("home-guide").hidden = standalone || !/iPhone|iPod/.test(navigator.userAgent);
remote.setAttribute("aria-pressed", String(Boolean(remoteAnchor)));
input.disabled = true;
startOffline();
(async () => {
  try {
    database = await openDatabase();
    choosePack(await restore());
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
  resumePack.disabled = pickPack.disabled = true;
  message("Apertura del roadbook…");
  refreshControls();
  try {
    const pack = await readPack(file);
    const wasChoosing = startReader.open;
    if (wasChoosing) startReader.close();
    let crew;
    try {
      crew = await selectCrew();
    } finally {
      if (wasChoosing) choosePack(savedSession);
    }
    if (crew === null) {
      message("");
      return;
    }
    const entries = await loadIcons(pack);
    try {
      const newRun = { id: crypto.randomUUID(), crew, rows: [] };
      await save(pack, newRun);
      run = newRun;
    } catch (error) {
      for (const [, asset] of entries) URL.revokeObjectURL(asset.url);
      throw error;
    }
    if (startReader.open) startReader.close();
    render(pack, entries);
    input.blur();
    if (remoteAnchor === null) window.scrollTo(0, 0);
    message("");
  } catch (error) {
    message(error?.name === "QuotaExceededError"
      ? "Spazio insufficiente per salvare il roadbook."
      : (error?.message || "Impossibile aprire il pack."));
  } finally {
    input.value = "";
    input.disabled = false;
    resumePack.disabled = pickPack.disabled = false;
    loading = false;
    refreshControls();
  }
});
remote.addEventListener("click", () => {
  remoteHelp.textContent = "Premi una volta il pulsante del telecomando.";
  remoteOff.hidden = remoteAnchor === null;
  remoteSetup.returnValue = "";
  remoteSetup.showModal();
  scheduleRemoteReturn();
});
remoteSetup.addEventListener("click", event => {
  if (event.detail === 0 || event.target.closest("button")) return;
  const viewport = window.visualViewport;
  const top = viewport?.offsetTop ?? 0;
  const left = viewport?.offsetLeft ?? 0;
  const height = viewport?.height ?? window.innerHeight;
  const width = viewport?.width ?? window.innerWidth;
  if (event.clientX < left || event.clientX >= left + width ||
      event.clientY < top || event.clientY >= top + height) return;
  saveRemoteCalibration({
    x: event.clientX - left,
    y: event.clientY - top,
    width: window.innerWidth
  });
  remoteSetup.close("calibrated");
});
remoteSetup.addEventListener("close", () => {
  if (remoteSetup.returnValue === "off") {
    saveRemoteCalibration(null);
    remoteReturn.hidden = true;
    notesNode.style.paddingTop = "";
    notesNode.style.paddingBottom = "";
    selectNote(active, true, false);
  } else if (remoteSetup.returnValue === "calibrated") {
    const pending = nextValidationIndex();
    if (active < pending && cards[pending]) selectNote(pending, true);
    else alignRemoteNote();
  }
  remote.blur();
  scheduleRemoteReturn();
});
remoteReturn.addEventListener("click", () => {
  remoteReturn.blur();
  const index = remoteNoteIndex();
  if (!remoteAnchor || !cards[index] || loading || validating) return;
  if (positions[index] && isNearCardMiddle(cards[index].getBoundingClientRect(), remoteNoteY(remotePoint().y))) {
    void validateNote(index);
  } else {
    selectNote(index, true);
  }
});
window.addEventListener("scroll", scheduleRemoteReturn, { passive: true });
window.addEventListener("resize", scheduleRemoteReturn);
window.visualViewport?.addEventListener("resize", scheduleRemoteReturn);
window.visualViewport?.addEventListener("scroll", scheduleRemoteReturn, { passive: true });
function enableSounds(event) {
  if (event.isTrusted && !event.repeat) {
    void unlockAudio().then(resumed => {
      if (resumed) refreshControls();
    });
  }
}
document.addEventListener("click", enableSounds, true);
document.addEventListener("keydown", event => {
  const enter = event.key === "Enter" || event.key === "Return" ||
    event.code === "Enter" || event.code === "NumpadEnter" || event.keyCode === 13;
  if (!enter || remoteSetup.open || runSetup.open || startReader.open || qrDialog.open || event.defaultPrevented || event.isComposing ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.target instanceof Element &&
      event.target.closest("button, input, select, textarea, a[href], [contenteditable]")) return;
  const pending = nextValidationIndex();
  if (!cards[pending]) return;
  event.preventDefault();
  enableSounds(event);
  if (!event.repeat) void validateNote(remoteNoteIndex());
});
csv.addEventListener("click", exportCsv);
byId("csv-save").addEventListener("click", exportCsv);
gps.addEventListener("click", event => {
  if (event.detail > 0) gps.blur();
  validationFeedback = "";
  if (!gpsEnabled) {
    enableGps();
    return;
  }
  gpsEnabled = false;
  gpsError = "";
  stopWatch();
  void updateScreenLock();
  refreshControls();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopWatch();
  else startWatch();
  void updateScreenLock();
  refreshControls();
});
