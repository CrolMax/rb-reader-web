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

export function validationCsv(rows) {
  const lines = rows.map(row => [
    row.note, row.time, row.distance.toFixed(1), row.accuracy.toFixed(1)
  ].join(","));
  return ["nota,ora_utc,distanza_m,precisione_gps_m", ...lines].join("\r\n") + "\r\n";
}
