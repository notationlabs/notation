const SVG = "http://www.w3.org/2000/svg";
const CHAR = 7.9;
const LINE = 19;
const GAP = 44;
const ICON = 16;
const LOGO = 22;
// The space around a title: the icon before it, and the logo after it.
const BEFORE = 12 + ICON + 8;
const AFTER = 14 + LOGO + 12;

export const element = (name, attributes = {}, ...children) => {
  const node = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  node.append(...children);
  return node;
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

/** Puts each box one column after the furthest box that points to it. */
function columnsOf(boxes, edges) {
  const column = new Map(boxes.map(({ key }) => [key, 0]));
  const forward = withoutLoops(boxes, edges);
  for (let i = 0; i < boxes.length; i++) {
    for (const { from, to } of forward) {
      column.set(to, Math.max(column.get(to), column.get(from) + 1));
    }
  }
  const columns = [];
  for (const box of boxes) (columns[column.get(box.key)] ??= []).push(box);
  return columns.filter(Boolean);
}

/**
 * Draws `boxes` and the arrows between them. A box is `{ key, title, lines }`,
 * where a line is `{ mark, text, tip, className }`. It can have `icons`, as
 * `{ service, provider }`. Returns the drawn boxes by
 * key, and the edges with their paths.
 */
export function draw(container, boxes, edges) {
  const columns = columnsOf(boxes, edges);
  const size = new Map(boxes.map((box) => [box.key, {
    width: Math.max(box.title.length * CHAR + BEFORE + AFTER, ...box.lines.map((l) => (l.text.length + 3.8) * CHAR + 24)),
    height: 34 + (box.lines.length ? box.lines.length * LINE + 6 : 0),
  }]));
  const place = new Map();
  const total = (items) => items.reduce((sum, b) => sum + size.get(b.key).height + 26, -26);
  const height = Math.max(...columns.map(total), 1);
  let x = 1;
  for (const items of columns) {
    // Near the boxes that point to it, so that arrows cross less.
    const pull = (box) => {
      const from = edges.filter((e) => e.to === box.key && place.has(e.from));
      const middle = (e) => place.get(e.from).y + place.get(e.from).height / 2;
      return from.length ? from.reduce((sum, e) => sum + middle(e), 0) / from.length : height / 2;
    };
    const order = new Map(items.map((box) => [box, pull(box)]));
    items.sort((a, b) => order.get(a) - order.get(b));
    let y = (height - total(items)) / 2 + 1;
    const width = Math.max(...items.map((b) => size.get(b.key).width));
    for (const box of items) {
      place.set(box.key, { x, y, width, height: size.get(box.key).height });
      y += size.get(box.key).height + 26;
    }
    x += width + GAP;
  }

  const width = Math.max(1, x - GAP + 2);
  const svg = element("svg", { viewBox: `0 0 ${width} ${height + 2}`, style: `max-width:${width}px;max-height:${height + 2}px` });
  svg.append(element("defs", {}, element("marker", { id: "arrow", viewBox: "0 0 8 8", refX: 7, refY: 4, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" }, element("path", { d: "M0 0 8 4 0 8", fill: "none", stroke: "var(--quiet)" }))));

  const drawn = edges.map((edge) => {
    let [a, b] = [place.get(edge.from), place.get(edge.to)];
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

  const nodes = new Map(boxes.map((box) => {
    const { x, y, width, height } = place.get(box.key);
    const round = box.round ? height / 2 : 0;
    const node = element("g", { class: `node ${box.className ?? ""}` },
      element("rect", { x, y, width, height, rx: round }),
      element("text", { x: x + BEFORE, y: y + 17, class: box.lines.length ? "title" : "" }, box.title));
    if (box.icons) {
      node.append(
        element("use", { href: `/icons/${box.icons.service}.svg#icon`, x: x + 12, y: y + 17 - ICON / 2, width: ICON, height: ICON }),
        element("use", { href: `/icons/${box.icons.provider}.svg#icon`, x: x + width - 12 - LOGO, y: y + 11, width: LOGO, height: 12 }),
      );
    }
    box.lines.forEach((line, i) => {
      const at = y + 34 + i * LINE + LINE / 2 - 2;
      node.append(element("g", { class: `line ${line.className ?? ""}` },
        element("title", {}, line.tip),
        element("text", { x: x + 12, y: at, class: "mark" }, line.mark),
        element("text", { x: x + 12 + CHAR * 3.8, y: at }, line.text)));
    });
    svg.append(node);
    return [box.key, node];
  }));
  container.replaceChildren(svg);
  return { svg, nodes, edges: drawn };
}
