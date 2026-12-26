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
export const callTo = (name) =>
  sessionStorage[`call:${name}`] ??
  (name.startsWith("object:") ? `sim GET ${name}:example/` : `sim ${samples[name] ?? `${name} '{}'`}`);

/** Draws the functions and the resources that pass data between them. */
export function drawSimulation(container, { manifest }, ask) {
  const functions = { "aws/lambda/LambdaFunction": "lambda:", "cloudflare/workers/WorkerScript": "worker:" };
  ruleSources.clear();
  const data = ["aws/sqs/Queue", "cloudflare/kv/KVNamespace", "aws/eventBridge/EventBus", "aws/eventBridge/DefaultEventBus"];
  const boxes = [];
  const links = [];
  for (const { id, kind, resource } of manifest.functions) {
    if (kind !== "DurableObject") continue;
    boxes.push({ key: id, title: id, lines: [], icons: iconsOf("cloudflare/workers/"), className: "function", round: true });
    const host = manifest.resources.find((r) => r.id === resource);
    for (const to of new Set(outputsIn(host?.params.Bindings))) {
      if (to !== id) links.push({ from: id, to });
    }
  }
  for (const { id, type, group, params } of manifest.resources) {
    if (type in functions) {
      boxes.push({ key: id, title: id.slice(functions[type].length), lines: [], icons: iconsOf(type), className: "function", round: true });
      for (const to of new Set(outputsIn([params.Environment, params.Bindings]))) {
        if (to !== id) links.push({ from: id, to });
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
  for (const { key, title } of boxes.filter((b) => b.round)) {
    const node = nodes.get(key);
    const { x, y, width, height } = node.querySelector("rect").getBBox();
    node.append(element("path", { class: "run", d: `M${x + width - 22} ${y + height / 2 - 4.5}v9l7-4.5z` }));
    node.setAttribute("tabindex", 0);
    node.setAttribute("role", "button");
    node.onclick = () => ask(callTo(title));
    node.onkeydown = (event) => event.key === "Enter" && ask(callTo(title));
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
    const effect = line.match(/^  (fetch|reply|read|write|send|retry|move|publish) +([^\s/]+)/);
    if (effect) {
      const [, verb, resource] = effect;
      if (verb === "fetch") {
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
