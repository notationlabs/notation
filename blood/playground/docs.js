import { icon, isIcon } from "/icons.js";
import { escape, get, highlight } from "/shared.js";

const $ = (selector) => document.querySelector(selector);

function inline(text) {
  return escape(text)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/:([\w-]+): ?/g, (text, name) => (isIcon(name) ? icon(name) : text))
    .replace(/\[([^\]]+)\]\(((?:\/|https?:\/\/)[^)]*)\)/g, '<a href="$2">$1</a>');
}

function markdown(text) {
  return text.trim().split(/(^```[\s\S]*?^```$)|\n{2,}/m).filter((b) => b?.trim()).map((block) => {
    block = block.trim();
    const fence = block.match(/^```(\w*)\n([\s\S]*?)\n?```$/);
    if (fence) return `<pre tabindex="0"><code>${fence[1] === "blood" ? highlight(fence[2]) : escape(fence[2])}</code></pre>`;
    const heading = block.match(/^(#+) (.*)/);
    if (heading) return `<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`;
    if (block.startsWith("- ")) return `<ul>${block.slice(2).split("\n- ").map((i) => `<li>${inline(i)}</li>`).join("")}</ul>`;
    if (block.startsWith("|")) {
      const rows = block.split("\n").filter((r) => !/^[|\s-]+$/.test(r)).map((r) => r.slice(1, -1).split("|").map((c) => inline(c.trim())));
      const row = (cells, tag) => `<tr>${cells.map((c) => `<${tag}>${c}</${tag}>`).join("")}</tr>`;
      return `<table>${row(rows[0], "th")}${rows.slice(1).map((r) => row(r, "td")).join("")}</table>`;
    }
    return `<p>${inline(block)}</p>`;
  }).join("");
}

const title = (text) => text.match(/^# (?::[\w-]+: )?(.*)/)[1];

let pages;
let reference;
let shown;

function referenceHtml(items) {
  const groups = Object.groupBy(items, (item) => item.name.split(".")[0]);
  return `<h1>Reference</h1>${Object.entries(groups).map(([name, list]) =>
    `<h2>${isIcon(name) ? icon(name) : ""}${escape(name)}</h2>${list.map((i) => `<pre tabindex="0"><code>${i.doc ? `<span class="c">/// ${escape(i.doc)}</span>\n` : ""}${highlight(i.sig)}</code></pre>`).join("")}`).join("")}`;
}

/** Shows the page `slug`, or the first one if there is no such page. */
export async function showDocs(slug) {
  const mine = (shown = { slug });
  pages ??= get("/pages");
  const all = await pages;
  if (mine !== shown) return;
  const page = all.find((p) => p.slug === slug) ?? (slug === "reference" ? undefined : all[0]);
  const list = [...all.map((p) => [p.slug, title(p.text)]), ["reference", "Reference"]];
  $("#pages").innerHTML = list.map(([s, name]) => `<a href="/docs/${s}" ${s === (page?.slug ?? slug) ? 'aria-current="page"' : ""}>${escape(name)}</a>`).join("");
  const show = (html) => {
    $("article").innerHTML = html;
    $("#page").scrollTop = 0;
  };
  if (page) return show(markdown(page.text));
  if (!reference) show("<h1>Reference</h1><p>Loading…</p>");
  reference ??= get("/reference");
  const items = await reference;
  if (mine === shown) show(referenceHtml(items));
}

/** Forgets what was loaded, and loads the page that is shown again. */
export async function refreshDocs() {
  pages = reference = undefined;
  if ($("#docs").hidden || !shown) return;
  const { scrollTop } = $("#page");
  await showDocs(shown.slug);
  $("#page").scrollTop = scrollTop;
}
