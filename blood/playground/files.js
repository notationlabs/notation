import { glyph } from "/icons.js";

const FIRST = "infra/shop.blood";

const baseName = (name) => name.split("/").at(-1);

/**
 * Lists the files in `tree`, and the open ones in `tabs`. Calls `show` with the
 * name of the file to show, or without one when no tab is open.
 *
 * A click opens a file in a preview tab, which the next file replaces. A double
 * click or an edit keeps the tab. The session remembers the tabs.
 */
export function createFiles({ tree, tabs, show }) {
  let open = JSON.parse(sessionStorage.tabs ?? "null") ?? [{ name: FIRST }];
  let current = sessionStorage.file ?? FIRST;
  let shown;
  let rows = new Map();
  let nodes = new Map();

  function render() {
    const wanted = open.map(({ name }) => {
      if (!nodes.has(name)) nodes.set(name, tabNode(name));
      return nodes.get(name);
    });
    // A tab that moves in the document loses the focus and its double click.
    if (wanted.some((node, i) => node !== tabs.children[i]) || wanted.length !== tabs.children.length) {
      tabs.replaceChildren(...wanted);
    }
    for (const { name, kept } of open) {
      nodes.get(name).classList.toggle("on", name === current);
      nodes.get(name).classList.toggle("preview", !kept);
    }
    for (const [name, row] of rows) row.ariaCurrent = String(name === current);
    nodes.get(current)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    sessionStorage.tabs = JSON.stringify(open);
    sessionStorage.file = current ?? "";
    if (shown !== current) show(current);
    shown = current;
  }

  function activate(name) {
    if (!open.some((tab) => tab.name === name)) {
      const preview = open.findIndex((tab) => !tab.kept);
      const after = open.findIndex((tab) => tab.name === current) + 1 || open.length;
      open.splice(preview < 0 ? after : preview, preview < 0 ? 0 : 1, { name });
    }
    current = name;
    render();
  }

  function keep(name) {
    const tab = open.find((tab) => tab.name === name);
    if (!tab || tab.kept) return;
    tab.kept = true;
    render();
  }

  function close(name) {
    const at = open.findIndex((tab) => tab.name === name);
    open.splice(at, 1);
    if (name === current) current = (open[at] ?? open.at(-1))?.name;
    render();
  }

  function tabNode(name) {
    const node = document.createElement("div");
    const label = document.createElement("button");
    const cross = document.createElement("button");
    label.textContent = baseName(name);
    label.title = name;
    label.onclick = () => activate(name);
    label.ondblclick = () => keep(name);
    cross.innerHTML = glyph("close");
    cross.className = "close";
    cross.ariaLabel = `Close ${baseName(name)}`;
    cross.onclick = () => close(name);
    node.append(label, cross);
    return node;
  }

  function fileRow(name, depth) {
    const row = document.createElement("button");
    row.innerHTML = glyph("blood");
    row.append(baseName(name));
    row.style.paddingLeft = `${(depth + 1) * 14}px`;
    row.onclick = () => activate(name);
    row.ondblclick = () => keep(name);
    rows.set(name, row);
    return row;
  }

  function folder(label, names, depth) {
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    details.open = true;
    summary.innerHTML = glyph("folder") + glyph("folder-open");
    summary.append(label);
    summary.style.paddingLeft = `${depth + 1}rem`;
    details.append(summary, ...branch(names, depth + 1));
    return details;
  }

  /** The rows for `names`, which have the same folders up to `depth`. */
  function branch(names, depth = 0) {
    const inFolder = (name) => name.split("/").length > depth + 1;
    const folders = Map.groupBy(names.filter(inFolder), (name) => name.split("/")[depth]);
    return [
      ...[...folders].map(([label, inside]) => folder(label, inside, depth)),
      ...names.filter((name) => !inFolder(name)).map((name) => fileRow(name, depth)),
    ];
  }

  return {
    keep,
    /** Lists other files, and shows the current one again. */
    load(names) {
      rows = new Map();
      nodes = new Map();
      shown = undefined;
      tree.replaceChildren(...branch(names));
      open = open.filter((tab) => names.includes(tab.name));
      if (!open.some((tab) => tab.name === current)) current = open[0]?.name;
      render();
    },
  };
}
