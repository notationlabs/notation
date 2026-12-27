// Serves the playground and the docs, and updates the page when Blood code,
// the docs or the page change. Run it with `pok playground`.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { promisify } from "node:util";

const PORT = 4700;
const HOST = `localhost:${PORT}`;
const HERE = import.meta.dirname;
const BLOOD = path.dirname(HERE);
const OUT = path.join(BLOOD, ".out");
// The page edits a copy of the shop in its own workspace, so code that doesn't
// compile there can't break `blood check` in the repo.
const COPY = path.join(OUT, "playground");
const SHOP = path.join(COPY, "examples/shop");
const SOURCE = path.join(BLOOD, "examples/shop");
const ORIGINALS = path.join(COPY, "originals");
const RUN_LIMIT_MS = 60_000;

const run = promisify(execFile);
const env = {
  ...process.env,
  PATH: `${OUT}:${process.env.PATH}`,
};
// Changing shell profiles must not look like an account move in the saved preview.
const preview = { ...env, CLOUDFLARE_ACCOUNT_ID: "playground" };

/** The paths of the Blood files in `dir`, those in folders first. */
const bloodFiles = (dir, prefix = "") => {
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    // Blood keeps its cache in a folder called `.blood`.
    .filter((entry) => !entry.name.startsWith("."))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  return [
    ...entries
      .filter((entry) => entry.isDirectory() && entry.name !== "node_modules")
      .flatMap(({ name }) => bloodFiles(path.join(dir, name), `${prefix}${name}/`)),
    ...entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".blood"))
      .map(({ name }) => prefix + name),
  ];
};
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const read = (file) =>
  fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined;

function sync({ reset = false } = {}) {
  fs.rmSync(path.join(COPY, "packages"), { recursive: true, force: true });
  fs.cpSync(
    path.join(BLOOD, "packages/notation"),
    path.join(COPY, "packages/notation"),
    { recursive: true },
  );
  fs.mkdirSync(SHOP, { recursive: true });
  fs.mkdirSync(ORIGINALS, { recursive: true });
  fs.writeFileSync(
    path.join(COPY, "workspace.blood"),
    'Workspace {\n    members: ["packages/*", "examples/*", "examples/shop/.notation/*"]\n}\n',
  );
  const names = bloodFiles(SOURCE);
  // Remove a file that the shop no longer has, unless it was edited.
  for (const name of bloodFiles(SHOP)) {
    if (names.includes(name)) continue;
    if (reset || read(path.join(SHOP, name)) === read(path.join(ORIGINALS, name))) {
      fs.rmSync(path.join(SHOP, name));
    }
  }
  for (const name of names) {
    const source = read(path.join(SOURCE, name));
    const mine = read(path.join(SHOP, name));
    const original = read(path.join(ORIGINALS, name));
    // Keep a file that was edited in the page.
    if (reset || mine === undefined || mine === original) {
      write(path.join(SHOP, name), source);
    }
    write(path.join(ORIGINALS, name), source);
  }
  if (reset) fs.rmSync(path.join(SHOP, ".notation"), { recursive: true, force: true });
}

async function buildCommands() {
  for (const [entry, name] of [["notation.cli.main", "notation"], ["notation.sim.main", "sim"]]) {
    await run("blood", ["build", entry, "-o", `.out/${name}`], { cwd: BLOOD });
  }
}

const files = () =>
  bloodFiles(SHOP)
    .filter((name) => name !== "package.blood")
    .map((name) => ({ name, text: read(path.join(SHOP, name)) }));

/** Splits a command into words. Single and double quotes group words. */
function words(command) {
  return [...command.matchAll(/(?:'[^']*'|"(?:\\.|[^"\\])*"|[^\s'"])+/g)].map(
    ([word]) =>
      word.replace(/'([^']*)'|"((?:\\.|[^"\\])*)"/g, (_, single, double) =>
        single ?? double.replace(/\\(["\\])/g, "$1"),
      ),
  );
}

function execute(command, json = false) {
  const [program, ...args] = words(command);
  if (!["notation", "sim", "blood"].includes(program)) {
    return { code: 127, output: `${program}: command not found. Try notation, sim, blood, clear or reset.` };
  }
  // The playground terminal receives stdout over a pipe.
  if (program === "notation" && ["plan", "deploy", "destroy"].includes(args[0]) &&
      !args.includes("--json") && !args.includes("--pretty")) {
    args.push("--pretty");
  }
  return new Promise((resolve) => {
    // Its own process group, so that the time limit also stops the children.
    const live = program === "notation" && args.includes("--live");
    const child = spawn(program, args, { cwd: SHOP, env: live ? env : preview, detached: true });
    let output = "";
    let stdout = "";
    child.stdin.end();
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      output += chunk;
      if (json) stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => (output += chunk));
    const timer = setTimeout(() => {
      output += `\nStopped after ${RUN_LIMIT_MS / 1000} seconds.`;
      process.kill(-child.pid, "SIGKILL");
    }, RUN_LIMIT_MS);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: 1, output: error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, output: (json && code === 0 ? stdout : output).trimEnd() });
    });
  });
}

/** What the code declares, what is deployed, and the plan between them. */
async function infrastructure() {
  const planned = await execute("notation plan --json", true);
  if (planned.code) return { problem: planned.output };
  const declared = await execute("blood run --dev", true);
  if (declared.code) return { problem: declared.output };
  const manifest = JSON.parse(declared.output);
  // Where the CLI's fake engine keeps what it deployed.
  const state = read(path.join(SHOP, `.notation/fake/${manifest.app}--${manifest.stage}.json`));
  return {
    manifest,
    deployed: state ? JSON.parse(state) : { resources: [] },
    plan: JSON.parse(planned.output),
  };
}

/** Runs one job at a time, because each one reads or writes the shop's files. */
let last = Promise.resolve();
function queue(job) {
  const result = last.then(job);
  last = result.catch(() => {});
  return result;
}

const HIDDEN = /\.Sim$|\.(derive|declare|sim)_|\.(allow|policy|offer_to_lambda|lambda_resource)\b|\.(Infra|Provider)\.|\.Provider$/;
const SDK = new Set([
  "App", "Error", "Infra", "SharedState", "StateToken", "StateSecret", "StateKey",
  "Group", "GroupId", "Id", "Identity", "Function", "Resource", "Manifest",
  "ResourceType", "ResourceRef", "ResourceOptions", "StatelessType", "StatelessRef",
  "StatelessOptions", "output", "optional_output", "state_output", "credential",
  "all", "Output", "OutputOf", "Joined", "Derived", "StateOutput",
  "Credential", "Track", "SecretInput", "Env", "Dotenv", "OnePassword", "Infisical",
  "ApiCredential", "env", "dotenv", "one_password", "infisical",
  "dotenv_secret", "api_credential", "infisical_secret",
  "bundle", "Bundle", "BundleOptions", "Platform", "file", "zip", "value",
  "params", "Request", "Response", "ResponseOptions", "BadRequest",
]);

/** Load the names and the full definitions in two compiler calls. */
async function reference() {
  const options = { cwd: BLOOD, maxBuffer: 1 << 24 };
  const { stdout } = await run(
    "blood",
    ["map", "--json", "--sig", "--docs", "aws.*", "cloudflare.*", "notation.*"],
    options,
  );
  const entries = JSON.parse(stdout).sigs.filter(
    ({ name, kind, visibility, file }) =>
      visibility === "pub" &&
      kind !== "impl" &&
      !/(?:\/resources\/|\/(?:client|resources|simulated_fetch)\.blood$)/.test(file) &&
      !HIDDEN.test(name) &&
      (!name.startsWith("notation.") || SDK.has(name.split(".")[1])),
  );
  const whole = entries
    .filter(({ kind }) => ["service", "struct", "enum"].includes(kind))
    .map(({ name }) => name);
  const definitions = await run("blood", ["show", "--json", ...whole], options);
  const byName = new Map(JSON.parse(definitions.stdout).items.map(({ name, text }) => {
    const start = text.search(/^pub /m);
    if (start < 0) throw new Error(`No public definition for ${name}`);
    return [name, text.slice(start).trimEnd()];
  }));
  return entries.map(({ name, sig, doc }) => ({ name, sig: byName.get(name) ?? sig, doc }));
}

const docs = () =>
  fs
    .readdirSync(path.join(HERE, "docs"))
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => ({
      slug: name.replace(/^\d+-|\.md$/g, ""),
      text: read(path.join(HERE, "docs", name)),
    }));

const pages = new Set();

async function body(request) {
  let text = "";
  for await (const chunk of request) text += chunk;
  return JSON.parse(text);
}

const page = (name, type) => (_, response) => {
  response.setHeader("content-type", `${type}; charset=utf-8`);
  response.end(read(path.join(HERE, name)));
};

const routes = {
  "GET /": page("index.html", "text/html"),
  "GET /docs": page("index.html", "text/html"),
  "GET /style.css": page("style.css", "text/css"),
  ...Object.fromEntries(
    fs.readdirSync(path.join(HERE, "icons")).map((name) => [
      `GET /icons/${name}`,
      page(`icons/${name}`, "image/svg+xml"),
    ]),
  ),
  ...Object.fromEntries(
    ["docs", "editor", "files", "graph", "icons", "infrastructure", "play", "shared", "simulator", "split", "terminal"].map((name) => [
      `GET /${name}.js`,
      page(`${name}.js`, "text/javascript"),
    ]),
  ),
  "GET /files": () => files(),
  "GET /pages": () => docs(),
  "GET /reference": () => queue(reference),
  "GET /changes": (request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write("retry: 500\n\n");
    pages.add(response);
    request.on("close", () => pages.delete(response));
  },
  "POST /plan": async (request) => {
    const edited = await body(request);
    return queue(() => {
      const known = new Set(files().map((file) => file.name));
      for (const { name, text } of edited) {
        if (known.has(name)) fs.writeFileSync(path.join(SHOP, name), text);
      }
      return infrastructure();
    });
  },
  "POST /run": async (request) => {
    const { command } = await body(request);
    return queue(() => execute(command));
  },
  "POST /reset": () =>
    queue(() => {
      sync({ reset: true });
      return files();
    }),
};

const server = http.createServer(async (request, response) => {
  // The server runs code, so it answers only its own page. The host check
  // stops DNS rebinding, and the origin check stops other sites.
  const { host, origin } = request.headers;
  const url = request.url.replace(/\?.*/, "").replace(/^\/docs\/[\w-]+$/, "/docs");
  const route = routes[`${request.method} ${url}`];
  if (host !== HOST || (request.method === "POST" && origin !== `http://${HOST}`)) {
    response.writeHead(403).end();
    return;
  }
  if (!route) {
    response.writeHead(404).end();
    return;
  }
  try {
    const result = await route(request, response);
    if (result === undefined) return;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(result));
  } catch (error) {
    response.writeHead(500).end(String(error.stderr || error.message));
  }
});

let changed;
const kinds = new Set();
function watch(dir) {
  fs.watch(path.join(BLOOD, dir), { recursive: true }, (_, name) => {
    if (!/^[^.].*\.(blood|html|css|js|svg|md)$/.test(name ?? "") || name.includes("/.")) return;
    kinds.add(dir === "playground" ? path.extname(name).slice(1) : "blood");
    clearTimeout(changed);
    changed = setTimeout(refresh, 200);
  });
}

/** Tells the open pages which kinds of files changed. */
function refresh() {
  return queue(async () => {
    const mine = [...kinds];
    kinds.clear();
    if (mine.includes("blood")) {
      sync();
      try {
        await buildCommands();
      } catch (error) {
        console.error(String(error.stdout || error.message));
      }
    }
    for (const open of pages) open.write(`data: ${JSON.stringify(mine)}\n\n`);
  });
}

sync();
await buildCommands();
for (const dir of ["packages", "examples", "playground"]) watch(dir);
server.listen(PORT, "localhost", () => console.log(`http://${HOST}`));
