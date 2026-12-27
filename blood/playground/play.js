import { createEditor } from "/editor.js";
import { createFiles } from "/files.js";
import { drawInfrastructure } from "/infrastructure.js";
import { get, highlight } from "/shared.js";
import { callTo, drawSimulation, replay } from "/simulator.js";
import { createSplit } from "/split.js";
import { createTerminal } from "/terminal.js";

const $ = (selector) => document.querySelector(selector);

const post = async (url, value = {}) => {
  const response = await fetch(url, { method: "POST", body: JSON.stringify(value) });
  if (!response.ok) throw new Error(await response.text());
  return response.json();
};

// Code

let files = [];
let current;
let typing;

const textOf = (name) => files.find((f) => f.name === name)?.text;

const editor = createEditor($("#editor pre"), {
  highlight,
  onChange(text) {
    files.find((f) => f.name === current).text = text;
    list.keep(current);
    clearTimeout(typing);
    typing = setTimeout(plan, 400);
  },
});

const list = createFiles({
  tree: $("#files"),
  tabs: $("#tabs"),
  show(name) {
    current = name;
    $("#editor").hidden = !name;
    if (name) editor.show(textOf(name));
  },
});

const loadFiles = (loaded) => {
  files = loaded;
  list.load(files.map((f) => f.name));
};

$("#editor").onkeydown = (event) => {
  // Tab writes spaces, so Escape is the way out with the keyboard.
  if (event.key === "Escape") terminal.focus();
};

let plans = 0;
let planned;
async function plan() {
  const mine = ++plans;
  typing = undefined;
  $("#graph").classList.add("stale");
  $("#status").textContent = "planning…";
  let result;
  try {
    result = await post("/plan", files);
  } catch (error) {
    result = { problem: error.message };
  }
  if (mine !== plans) return;
  $("#problem").textContent = result.problem ?? "";
  $("#status").textContent = result.problem ? "plan failed" : `${result.manifest.app} · ${result.manifest.stage}`;
  if (result.problem) return;
  $("#graph").classList.remove("stale");
  planned = result;
  drawGraph();
}

// The two views of the infrastructure. The hash keeps the view on a reload.

const simulating = () => location.hash === "#simulator";

function drawGraph() {
  if (!planned) return;
  if (simulating()) drawSimulation($("#graph"), planned, ask);
  else drawInfrastructure($("#graph"), planned);
}

function showView() {
  for (const tab of document.querySelectorAll("#views button")) {
    tab.ariaSelected = String((tab.dataset.view === "simulator") === simulating());
  }
  // The way back from the docs goes to the same view.
  $("#to-play").href = `/${location.hash}`;
  drawGraph();
}

const suggestion = () => (simulating() ? callTo("checkout") : "notation plan");

function openView(view) {
  const untouched = !terminal.text || terminal.text === suggestion();
  history.replaceState(null, "", view === "simulator" ? "/#simulator" : "/");
  showView();
  return untouched;
}

for (const tab of document.querySelectorAll("#views button")) {
  tab.onclick = () => openView(tab.dataset.view) && terminal.set(suggestion());
}

/** Puts a command in the prompt. */
function ask(command) {
  terminal.set(command);
  terminal.focus();
}

// Terminal

const terminal = createTerminal($("#terminal"), {
  async run(command) {
    if (command === "clear") return terminal.clear();
    if (command === "reset") {
      loadFiles(await post("/reset"));
      terminal.clear();
      return plan();
    }
    const called = /^sim \S+ \S/.test(command);
    // Show the view that the command is about.
    if (called && !simulating()) openView("simulator");
    if (/^notation /.test(command) && simulating()) openView("infrastructure");
    const { code, output } = await post("/run", { command });
    if (called && !code) {
      sessionStorage[`call:${output.split(" ")[0]}`] = command;
      await replay(output, terminal.print);
    } else if (output) {
      terminal.print(output, code ? "bad" : "");
    }
    if (/^notation (deploy|destroy)/.test(command)) await plan();
  },
});

createSplit($("#play > [role=separator]"), $("#play"), "--code");
createSplit($("#result > [role=separator]"), $("#play"), "--graph");

let started;

/** Shows the playground, which the first time also loads the files. */
export async function showPlay() {
  showView();
  if (started) return;
  started = true;
  terminal.set(suggestion());
  loadFiles(await get("/files"));
  plan();
}

/** Loads the files that changed on the disk, but not over an edit. */
export async function refreshPlay() {
  if (!started || typing) return;
  const loaded = await get("/files");
  if (typing) return;
  const names = (list) => list.map((f) => f.name).join();
  const before = textOf(current);
  if (names(loaded) !== names(files)) {
    loadFiles(loaded);
  } else {
    files = loaded;
    if (textOf(current) !== before) editor.show(textOf(current));
  }
  plan();
}
