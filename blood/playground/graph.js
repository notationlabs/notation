const SVG = "http://www.w3.org/2000/svg";
const FONT = "system-ui, sans-serif";
const TITLE = `600 13px ${FONT}`;
const TEXT = `12px ${FONT}`;

const PAD = 12;
const ICON = 16;
// The titles and the lines start at the same place, after the icon.
const INDENT = PAD + ICON + 8;
const HEAD = 36;
const LINE = 18;
const BETWEEN = { x: 48, y: 16 };
// The space in a provider's frame. The top has the logo.
const FRAME = { x: 16, top: 42, bottom: 16, between: 12 };
const LARGEST = 1.25;

export const element = (name, attributes = {}, ...children) => {
  const node = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  node.append(...children);
  return node;
};

const canvas = document.createElement("canvas").getContext("2d");
const widthOf = (text, font) => {
  canvas.font = font;
  return canvas.measureText(text).width;
};

/** Leaves out the edges that close a loop, so that the rest can be layered. */
function withoutLoops(boxes, edges) {
  const state = new Map();
  const kept = [];
  const visit = (key) => {
    state.set(key, "open");
    for (const edge of edges.filter((e) => e.from === key)) {
      if (state.get(edge.to) === "open") continue;
      kept.push(edge);
      if (!state.has(edge.to)) visit(edge.to);
    }
    state.set(key, "done");
  };
  for (const { key } of boxes) if (!state.has(key)) visit(key);
  return kept;
}

/** Leaves out each edge between two boxes that a longer path also connects. */
export function withoutShortcuts(boxes, edges) {
  const forward = withoutLoops(boxes, edges);
  const next = Map.groupBy(forward, (edge) => edge.from);
  const reaches = (from, to) =>
    (next.get(from) ?? []).some((edge) => edge.to === to || reaches(edge.to, to));
  const shortcut = ({ from, to }) =>
    next.get(from).some((edge) => edge.to !== to && reaches(edge.to, to));
  return edges.filter((edge) => !forward.includes(edge) || !shortcut(edge));
}

/** Puts each box one column after the furthest box that points to it. */
function columnsOf(boxes, forward) {
  const column = new Map(boxes.map(({ key }) => [key, 0]));
  for (let i = 0; i < boxes.length; i++) {
    for (const { from, to } of forward) {
      column.set(to, Math.max(column.get(to), column.get(from) + 1));
    }
  }
  const columns = [];
  for (const box of boxes) (columns[column.get(box.key)] ??= []).push(box);
  return columns.filter(Boolean);
}

function sizeOf({ title, lines }) {
  const head = INDENT + widthOf(title, TITLE) + PAD;
  // The mark of a single line goes after the title.
  if (lines.length < 2) return { width: head + 20, height: HEAD };
  return {
    width: Math.max(head, ...lines.map(({ text }) => INDENT + widthOf(text, TEXT) + PAD)),
    height: HEAD + lines.length * LINE + 8,
  };
}

/** Returns where the boxes go, from the top left, and the size of them all. */
function arrange(boxes, edges) {
  const keys = new Set(boxes.map((box) => box.key));
  const forward = withoutLoops(boxes, edges.filter((e) => keys.has(e.from) && keys.has(e.to)));
  const columns = columnsOf(boxes, forward);
  const places = new Map();
  let x = 0;
  for (const items of columns) {
    const sizes = items.map(sizeOf);
    const width = Math.max(...sizes.map((size) => size.width));
    let y = 0;
    items.forEach((box, i) => {
      places.set(box.key, { x, y, width, height: sizes[i].height });
      y += sizes[i].height + BETWEEN.y;
    });
    for (const box of items) places.get(box.key).y -= y / 2;
    x += width + BETWEEN.x;
  }

  const middle = (key) => places.get(key).y + places.get(key).height / 2;
  // Moves the boxes of a column next to the boxes that `beside` returns, so
  // that the arrows are straight where they can be.
  const settle = (items, beside) => {
    const wanted = new Map(items.map(({ key }) => {
      const near = beside(key);
      return [key, near.length ? near.reduce((sum, k) => sum + middle(k), 0) / near.length : middle(key)];
    }));
    items.sort((a, b) => wanted.get(a.key) - wanted.get(b.key));
    let free = -Infinity;
    let moved = 0;
    for (const { key } of items) {
      const place = places.get(key);
      place.y = Math.max(wanted.get(key) - place.height / 2, free);
      free = place.y + place.height + BETWEEN.y;
      moved += middle(key) - wanted.get(key);
    }
    for (const { key } of items) places.get(key).y -= moved / items.length;
  };
  const before = (key) => forward.filter((e) => e.to === key).map((e) => e.from);
  const after = (key) => forward.filter((e) => e.from === key).map((e) => e.to);
  for (let i = 0; i < 3; i++) {
    for (const items of columns) settle(items, before);
    for (const items of columns.toReversed()) settle(items, after);
  }

  const all = [...places.values()];
  const top = Math.min(...all.map((place) => place.y));
  for (const place of all) place.y -= top;
  return { places, width: x - BETWEEN.x, height: Math.max(...all.map((p) => p.y + p.height)) };
}

function drawBox(box, { x, y, width, height }) {
  const node = element("g", { class: `node ${box.className ?? ""}` },
    element("rect", { x, y, width, height, rx: box.round ? height / 2 : 8 }),
    element("text", { x: x + INDENT, y: y + HEAD / 2, class: "title" }, box.title));
  if (box.icons) {
    node.append(element("use", { href: `/icons/${box.icons.service}.svg#icon`, x: x + PAD, y: y + (HEAD - ICON) / 2, width: ICON, height: ICON }));
  }
  const single = box.lines.length === 1;
  box.lines.forEach((line, i) => {
    const at = single ? y + HEAD / 2 : y + HEAD + (i + 0.5) * LINE;
    const mark = element("text", { x: single ? x + width - PAD - 4 : x + PAD + ICON / 2, y: at, class: "mark" }, line.mark);
    const group = element("g", { class: `line ${line.className ?? ""}` }, element("title", {}, line.tip), mark);
    if (single) node.prepend(element("title", {}, line.tip));
    else group.append(element("text", { x: x + INDENT, y: at }, line.text));
    node.append(group);
  });
  return node;
}

/**
 * Draws `boxes` and the arrows between them, in a frame for each provider. A
 * box is `{ key, title, lines }`, where a line is `{ mark, text, tip,
 * className }`. It can have `icons`, as `{ service, provider }`. Returns the
 * drawn boxes by key, and the edges with their paths.
 */
export function draw(container, boxes, edges) {
  const places = new Map();
  const frames = [];
  let height = 0;
  for (const [provider, inside] of Map.groupBy(boxes, (box) => box.icons?.provider)) {
    const group = arrange(inside, edges);
    for (const [key, place] of group.places) {
      places.set(key, { ...place, x: place.x + FRAME.x, y: place.y + height + FRAME.top });
    }
    frames.push({ provider, y: height, width: group.width + 2 * FRAME.x, height: group.height + FRAME.top + FRAME.bottom });
    height += frames.at(-1).height + FRAME.between;
  }
  height = Math.max(1, height - FRAME.between);
  const width = Math.max(1, ...frames.map((frame) => frame.width));

  const svg = element("svg", {
    // The strokes on the edge need one more unit on each side.
    viewBox: `-1 -1 ${width + 2} ${height + 2}`,
    style: `max-width:${width * LARGEST}px;max-height:${height * LARGEST}px`,
  });
  svg.append(element("defs", {}, element("marker", { id: "arrow", viewBox: "0 0 8 8", refX: 7, refY: 4, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" }, element("path", { d: "M1 1 7 4 1 7" }))));
  for (const frame of frames.filter((frame) => frame.provider)) {
    svg.append(element("g", { class: "frame" },
      element("rect", { x: 0, y: frame.y, width, height: frame.height, rx: 12 }),
      element("use", { href: `/icons/${frame.provider}.svg#icon`, x: FRAME.x, y: frame.y + 13, width: 26, height: 16 })));
  }

  const drawn = edges.map((edge) => {
    let [a, b] = [places.get(edge.from), places.get(edge.to)];
    const back = b.x < a.x;
    if (back) [a, b] = [b, a];
    const [x1, y1, y2] = [a.x + a.width, a.y + a.height / 2, b.y + b.height / 2];
    const same = a.x === b.x;
    const bend = same ? 40 : (b.x - x1) / 2;
    const x2 = same ? b.x + b.width : b.x;
    const path = element("path", {
      class: `edge ${edge.className ?? ""}`,
      d: `M${x1} ${y1}C${x1 + bend} ${y1} ${same ? x2 + bend : x2 - bend} ${y2} ${x2} ${y2}`,
      [back ? "marker-start" : "marker-end"]: "url(#arrow)",
    });
    svg.append(path);
    return { ...edge, path, back };
  });

  const nodes = new Map(boxes.map((box) => [box.key, drawBox(box, places.get(box.key))]));
  svg.append(...nodes.values());
  container.replaceChildren(svg);
  return { svg, nodes, edges: drawn };
}
