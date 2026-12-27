import { draw, element } from "/graph.js";
import { iconsOf } from "/icons.js";

const samples = {
  price: "GET '/prices/tea?quantity=2'",
  checkout: `POST /orders '{"id":"1","item":"tea"}'`,
  ship: `ship '{"id":"1","item":"tea"}'`,
  "views-record": `POST views-record '{"page":"/"}'`,
  "views-count": "GET 'views-count?page=/'",
};

const still = matchMedia("(prefers-reduced-motion: reduce)");
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

let nodes = new Map();
let edges = [];
let dot;
const ruleSources = new Map();

/** The IDs of the resources whose outputs `value` contains. */
const outputsIn = (value) =>
  value?.$output ? [value.$output.resource]
  : value?.$namespace ? [`object:${value.$namespace}`]
  : value && typeof value === "object" ? Object.values(value).flatMap(outputsIn)
  : [];

/** The command that ran the function last, or an example of one. */
export function callTo(name, params = []) {
  const last = sessionStorage[`call:${name}`];
  if (last) return last;
  if (name.startsWith("object:")) return `sim GET ${name}:example/`;
  if (name.startsWith("tail:")) return `sim ${name} '[{"outcome":"ok","logs":[],"exceptions":[]}]'`;
  if (name.startsWith("rpc:")) {
    const target = name.replace(/^(rpc:object:[^:]+):/, "$1:example:");
    return `sim ${target} '${JSON.stringify(params)}'`;
  }
  return `sim ${samples[name] ?? `${name} '{}'`}`;
}

/** Draws the functions and the resources that pass data between them. */
export function drawSimulation(container, { manifest }, ask) {
  const functions = { "aws/lambda/LambdaFunction": "lambda:", "cloudflare/workers/WorkerScript": "worker:" };
  ruleSources.clear();
  const data = ["aws/sqs/Queue", "cloudflare/kv/KVNamespace", "aws/eventBridge/EventBus", "aws/eventBridge/DefaultEventBus"];
  const boxes = [];
  const links = [];
  const handlers = Map.groupBy(manifest.functions, ({ resource, kind, id, method }) =>
    kind === "DurableObject" ? method?.owner ?? id : resource,
  );
  const targets = (key) => (handlers.get(key) ?? [])
    .filter((f) => f.method?.name !== "tail")
    .map((f) => f.method ? f.id : key);
  function addHandlers(id, type, params) {
    for (const { id: name, method, params: args } of handlers.get(id) ?? []) {
      const key = method ? name : id;
      boxes.push({ key, title: name, args, lines: [], icons: iconsOf(type), className: "function", round: true });
      for (const target of new Set(outputsIn([params.Environment, params.Bindings]))) {
        for (const to of handlers.has(target) ? targets(target) : [target]) {
          if (to !== key) links.push({ from: key, to });
        }
      }
      for (const worker of new Set(outputsIn(params.TailConsumers))) {
        links.push({ from: key, to: `tail:${worker.slice("worker:".length)}` });
      }
    }
  }
  for (const [id, group] of handlers) {
    if (!id.startsWith("object:")) continue;
    const host = manifest.resources.find((r) => r.id === group[0].resource);
    addHandlers(id, "cloudflare/workers/", host?.params ?? {});
  }
  for (const { id, type, group, params } of manifest.resources) {
    if (type in functions) {
      if (handlers.has(id)) {
        addHandlers(id, type, params);
      } else {
        boxes.push({ key: id, title: id.slice(functions[type].length), lines: [], icons: iconsOf(type) });
      }
    } else if (data.includes(type)) {
      boxes.push({ key: id, title: group?.id ?? id, lines: [], icons: iconsOf(type) });
      for (const to of outputsIn(params.RedrivePolicy)) links.push({ from: id, to, className: "dead-letters" });
    } else if (type === "aws/eventBridge/rule" && params.State !== "DISABLED") {
      const bus = outputsIn(params.EventBusName)[0];
      if (bus) {
        ruleSources.set(id, bus);
        for (const target of params.Targets) {
          links.push({ from: bus, to: outputsIn(target.Arn)[0] });
        }
      }
    } else if (type === "aws/lambda/LambdaEventSourceMapping" && params.Enabled !== false) {
      links.push({ from: outputsIn(params.EventSourceArn)[0], to: outputsIn(params.FunctionName)[0] });
    }
  }
  const keys = new Set(boxes.map((box) => box.key));
  const drawn = draw(container, boxes, links.filter(({ from, to }) => keys.has(from) && keys.has(to)));
  ({ nodes, edges } = drawn);
  dot = element("circle", { id: "dot", r: 0 });
  drawn.svg.append(dot);
  for (const { key, title, args } of boxes.filter((b) => b.round)) {
    const node = nodes.get(key);
    const { x, y, width, height } = node.querySelector("rect").getBBox();
    node.append(element("path", { class: "run", d: `M${x + width - 22} ${y + height / 2 - 4.5}v9l7-4.5z` }));
    node.setAttribute("tabindex", 0);
    node.setAttribute("role", "button");
    node.onclick = () => ask(callTo(title, args));
    node.onkeydown = (event) => event.key === "Enter" && ask(callTo(title, args));
  }
}

async function travel(from, to, reading) {
  const edge = edges.find((e) => e.from === from && e.to === to);
  if (!edge || still.matches) return;
  // A path is drawn from left to right, also when its edge goes left.
  const reverse = edge.back !== reading;
  const length = edge.path.getTotalLength();
  const start = performance.now();
  dot.setAttribute("r", 5);
  await new Promise((done) => {
    const step = (now) => {
      const t = Math.min(1, (now - start) / 380);
      const { x, y } = edge.path.getPointAtLength((reverse ? 1 - t : t) * length);
      dot.setAttribute("cx", x);
      dot.setAttribute("cy", y);
      t < 1 ? requestAnimationFrame(step) : done();
    };
    requestAnimationFrame(step);
  });
  dot.setAttribute("r", 0);
}

async function flash(key) {
  nodes.get(key)?.classList.add("live");
  await wait(still.matches ? 0 : 160);
}

/** Prints what `sim` did, one line at a time, and moves the dot. */
export async function replay(output, print) {
  const functionKey = (name) => [`lambda:${name}`, `worker:${name}`, name].find((key) => nodes.has(key));
  const callers = [];
  let running;
  let queue;
  for (const line of output.split("\n")) {
    print(line || " ", /^  fail /.test(line) ? "bad" : "");
    const effect = line.match(/^  (fetch|call|reply|read|write|delete|send|retry|move|publish) +([^\s/]+)/);
    if (effect) {
      const [, verb, resource] = effect;
      if (verb === "fetch" || verb === "call") {
        callers.push(running);
        const target = functionKey(resource);
        await travel(running, target, false);
        running = target;
        await flash(running);
        continue;
      }
      if (verb === "reply") {
        const caller = callers.pop();
        await travel(caller, running, true);
        running = caller;
        continue;
      }
      if (verb === "retry") {
        await travel(queue, running, true);
        continue;
      }
      if (verb === "move") {
        await travel(queue, running, true);
        running = queue;
      }
      await travel(running, resource, verb === "read");
      await flash(verb === "read" ? running : resource);
      if (verb === "send" || verb === "move") queue = resource;
    } else if (/^  fail /.test(line)) {
      nodes.get(running)?.classList.add("failed");
      await wait(still.matches ? 0 : 320);
    } else if (/^[\w:-]+ /.test(line)) {
      const [name, rule] = line.split(" ");
      running = functionKey(name);
      const from = ruleSources.get(rule) ?? queue;
      if (from) await travel(from, running, false);
      nodes.get(running)?.classList.remove("failed");
      await flash(running);
    }
  }
  await wait(300);
  for (const node of nodes.values()) node.classList.remove("live", "failed");
}
