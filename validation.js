import { number } from "./tulip.js";

export const VALIDATION_RADIUS = 100;
const APPROACH_DISTANCE = 60;
const METERS_PER_DEGREE = 111320;
const RADIANS = Math.PI / 180;

export function notePosition(note) {
  const lat = number(note?.coord?.[0], note?.lat);
  const lon = number(note?.coord?.[1], note?.lon);
  if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}

function longitudeDelta(from, to) {
  return ((to - from + 540) % 360) - 180;
}

export function distanceToNote(position, note) {
  const latDelta = (position.lat - note.lat) * RADIANS;
  const lonDelta = longitudeDelta(note.lon, position.lon) * RADIANS;
  const a = Math.sin(latDelta / 2) ** 2 + Math.cos(note.lat * RADIANS) *
    Math.cos(position.lat * RADIANS) * Math.sin(lonDelta / 2) ** 2;
  return 12742017.6 * Math.asin(Math.sqrt(Math.min(1, a)));
}

export function bearingToNote(position, note) {
  const from = position.lat * RADIANS;
  const to = note.lat * RADIANS;
  const lon = longitudeDelta(position.lon, note.lon) * RADIANS;
  const y = Math.sin(lon) * Math.cos(to);
  const x = Math.cos(from) * Math.sin(to) - Math.sin(from) * Math.cos(to) * Math.cos(lon);
  return (Math.atan2(y, x) / RADIANS + 360) % 360;
}

export function isApproaching(position, note, previous, distance) {
  if (distance > VALIDATION_RADIUS) return false;
  if (!previous) return true;
  const lonScale = METERS_PER_DEGREE * Math.cos((previous.lat + note.lat) / 2 * RADIANS);
  const x = longitudeDelta(previous.lon, note.lon) * lonScale;
  const y = (note.lat - previous.lat) * METERS_PER_DEGREE;
  const length = Math.hypot(x, y);
  if (!length) return true;
  const px = longitudeDelta(previous.lon, position.lon) * lonScale;
  const py = (position.lat - previous.lat) * METERS_PER_DEGREE;
  const progress = (px * x + py * y) / (length * length);
  const projected = Math.max(0, Math.min(1, progress));
  return length * (1 - projected) <= APPROACH_DISTANCE;
}

function capPoint(note, bearing) {
  const start = notePosition(note);
  const km = number(note?.cap_km);
  if (!start || bearing === null || km === null) return null;
  const lat = start.lat * RADIANS;
  const arc = km / 6371.0088;
  const direction = bearing * RADIANS;
  const endLat = Math.asin(Math.sin(lat) * Math.cos(arc) +
    Math.cos(lat) * Math.sin(arc) * Math.cos(direction));
  const endLon = Math.atan2(Math.sin(direction) * Math.sin(arc) * Math.cos(lat),
    Math.cos(arc) - Math.sin(lat) * Math.sin(endLat));
  return { lat: endLat / RADIANS, lon: longitudeDelta(0, start.lon + endLon / RADIANS) };
}

export function csvNotes(notes) {
  let speedLimit = null;
  return notes.map((note, index) => {
    const previous = notes[index - 1];
    const capBearing = number(previous?.cap_hdr);
    const cap = capPoint(previous, capBearing);
    const outgoing = number(previous?.bearing_out, previous?.cap_small, previous?.cap, capBearing);
    const target = cap ? capPoint(previous, outgoing) : notePosition(notes[index + 1]);
    const names = [note.icons, note.draws].flatMap(items => Array.isArray(items) ? items : [])
      .map(icon => typeof icon === "string" ? icon : icon?.file || icon?.name || "").join(" ");
    const limitStart = number(/S\d{2}_(\d{1,3})km/i.exec(names)?.[1]);
    const endsLimit = /S99_end/i.test(names);
    const limit = endsLimit ? "END" : limitStart ?? speedLimit;
    speedLimit = endsLimit ? null : limitStart ?? speedLimit;
    return {
      parz: number(note.parz, note.km_parz),
      prog: number(note.prog, note.km_prog),
      cap, capBearing, capKm: number(previous?.cap_km), target, limit, speedLimit
    };
  });
}

function fixed(value, width) {
  return String(Math.min(10 ** width - 1, Math.max(0, Math.round(value)))).padStart(width, "0");
}

const clock = date => [date.getHours(), date.getMinutes(), date.getSeconds()]
  .map(value => fixed(value, 2)).join("");

export function validationCsv(run, notes) {
  const { rows } = run;
  const first = new Date(run.startedAt || rows[0].time);
  const last = rows.at(-1);
  const finished = last.index === notes.length - 1;
  const end = new Date(last.time);
  const day = [first.getDate(), first.getMonth() + 1, first.getFullYear() % 100]
    .map(value => fixed(value, 2)).join("");
  let points = 0, skip = 0, extra = 0, cap = 0, speed = 0, nextIndex = 0;
  const lines = rows.map(row => {
    const note = notes[row.index];
    points += row.index === 0 ? 0 : Math.trunc(row.distance ?? 0);
    skip += (row.index - nextIndex) * 450;
    nextIndex = row.index + 1;
    extra += row.extra ?? 0;
    cap += row.capDistance ?? 0;
    speed += row.speedPenalty ?? 0;
    return ["NOTE", row.index + 1, row.time, row.lat, row.lon, row.trip,
      note?.parz == null ? "" : Math.round(note.parz * 1000), note?.target?.lat, note?.target?.lon,
      row.limit ?? note?.limit, fixed(points, 4), fixed(cap, 4)].join(",");
  });
  const km = Math.round((notes[last.index]?.prog ?? 0) * 10);
  const elapsed = Math.max(1, (end - first) / 1000);
  const avg = finished ? km * 3600 / elapsed : 0;
  const crew = /^[0-9]{1,3}$/.test(run.crew ?? "") ? run.crew.padStart(3, "0") : "000";
  const meta = [crew, day, clock(first), finished ? clock(end) : "000000",
    ...[points, skip, extra, cap, speed].map(value => fixed(value, 4)),
    fixed(km, 5), fixed(avg, 3)].join("");
  if (finished) lines.push("END," + last.time);
  return [meta, ...lines, ""].join("\n");
}
