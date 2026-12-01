import { basename } from "./pack.js";

const NS = "http://www.w3.org/2000/svg";
const roads = [
  ["#dcdcdc", 5], ["#00f", 12, 5], ["#00f", 8, 2.5],
  ["#000", 3.5], ["#f00", 3.5, 0, "10 8"]
];

export function number(...values) {
  for (const value of values) {
    if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) continue;
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function shape(parent, tag, attributes) {
  const element = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  parent.append(element);
  return element;
}

function line(parent, [x1, y1], [x2, y2], stroke, width, dash) {
  const attrs = { x1, y1, x2, y2, stroke, "stroke-width": width, "stroke-linecap": "round" };
  if (dash) attrs["stroke-dasharray"] = dash;
  shape(parent, "line", attrs);
}

function roadType(note, side) {
  const suffix = side === "in" ? "In" : "Out";
  return number(note?.[`road_type_${side}`], note?.[`roadType${suffix}`], note?.[`road_${side}`]);
}

function road(parent, angle, type, arrow = false) {
  const style = roads[type ?? 0];
  if (!style || angle === null) return;
  const [ink, width, center, dash] = style;
  const radians = angle * Math.PI / 180;
  const x = Math.sin(radians), y = -Math.cos(radians);
  const radius = 62;
  const tip = [radius * x, radius * y];
  line(parent, [0,0], tip, ink, width, dash);
  if (center) line(parent, [0,0], tip, "white", center);
  if (arrow) {
    const back = [tip[0] - x * 12, tip[1] - y * 12];
    const arrowColor = type === 0 || type === null ? "#222" : ink;
    for (const sign of [-1, 1]) {
      line(parent, tip, [back[0] + sign * y * 7, back[1] - sign * x * 7], arrowColor, Math.min(5, width));
    }
  }
}

function branch(parent, item) {
  const x = number(item?.punta?.[0]), y = number(item?.punta?.[1]);
  if (x === null || y === null) return;
  // Bivio coordinates are already relative to the Editor canvas (+Y down).
  const from = [number(item.pivot?.[0]) ?? 0, number(item.pivot?.[1]) ?? 0];
  const tip = [x, y];
  const width = Math.min(16, Math.max(1, number(item.th) ?? 2));
  line(parent, from, tip, "#9a9a9a", width);
  if ([1, 2].includes(number(item.rt))) line(parent, from, tip, "white", width / 3);
  const length = Math.hypot(x - from[0], y - from[1]);
  if (!length) return;
  const ux = (x - from[0]) / length, uy = (y - from[1]) / length;
  for (const distance of [2, 8]) {
    const cx = x - distance * ux, cy = y - distance * uy;
    line(parent, [cx - uy * 5, cy + ux * 5], [cx + uy * 5, cy - ux * 5], "#777", 2);
  }
}

function addIcon(svg, icon, asset, centered) {
  if (!asset) return;
  const height = Math.min(60, Math.max(9, number(icon.size) ?? 28));
  const width = height * Math.min(3, Math.max(0.5, asset.aspect));
  const x = centered ? -width / 2 : (number(icon.pos?.[0]) ?? -60) * 0.9;
  const y = centered ? -height / 2 : (number(icon.pos?.[1]) ?? 40) * 0.9;
  const angle = number(icon.angle, icon.rot, icon.deg) ?? 0;
  const transform = `translate(${x} ${y}) rotate(${angle})${icon.flipX === true ? " scale(-1 1)" : ""}`;
  shape(svg, "image", { x: 0, y: 0, width, height, href: asset.url, transform });
}

export function drawTulip(notes, index, urls) {
  const note = notes[index];
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("class", "tulip");
  svg.setAttribute("viewBox", "-80 -76 160 152");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Schema del bivio");
  if (Array.isArray(note.bivio)) note.bivio.forEach(item => branch(svg, item));
  const firstOrLast = index === 0 || index === notes.length - 1;
  const incoming = number(note.bearing_in);
  const outgoing = number(note.bearing_out, note.cap_small, note.cap);
  road(svg, 180, roadType(note, "in") ?? roadType(notes[index - 1], "out"));
  road(svg, firstOrLast ? 0 : outgoing === null ? null : outgoing - (incoming ?? 0), roadType(note, "out"), true);
  shape(svg, "circle", { cx: 0, cy: 0, r: 5.5, fill: "white", stroke: "black", "stroke-width": 1.5 });
  for (const icon of Array.isArray(note.icons) ? note.icons : []) {
    if (!icon) continue;
    const name = basename(icon.file || icon.name);
    addIcon(svg, icon, urls.get(name), /rotonda|rotatoria/i.test(name));
  }
  return svg;
}
