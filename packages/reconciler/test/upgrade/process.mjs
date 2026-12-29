// One process of a deploy, for `upgrade.test.ts`. It runs `deployment.mjs` with
// the packages of the checkout at `build`, so that the next process, of the
// same build or of another, finds what this one left.
//   node process.mjs '<json args>'
// Args: { build, ...args of runDeployment }
// Prints the result as one JSON line.
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { runDeployment } from "./deployment.mjs";

const { build, ...args } = JSON.parse(process.argv[2]);
const real = (p) => fs.realpathSync(p);
const imp = (p) => import(pathToFileURL(real(p)).href);
const reconcilerRoot = `${real(build)}/packages/reconciler`;
const durableRoot = real(`${reconcilerRoot}/node_modules/@notation/durable`);
const valibotRoot = real(`${reconcilerRoot}/node_modules/valibot`);
const pino = await imp(
  `${real(`${reconcilerRoot}/node_modules/pino`)}/pino.js`,
);

const result = await runDeployment(args, {
  durableRuntime: await imp(`${durableRoot}/dist/runtime.js`),
  sqlite: await imp(`${durableRoot}/dist/sqlite-node.js`),
  sdk: await imp(`${durableRoot}/dist/index.js`),
  durable: await imp(`${reconcilerRoot}/dist/durable/index.js`),
  reconciler: await imp(`${reconcilerRoot}/dist/index.js`),
  resource: await imp(`${real(build)}/packages/resource/dist/index.js`),
  valibot: await imp(`${valibotRoot}/dist/index.mjs`),
  pino: pino.default ?? pino,
});
console.log(JSON.stringify(result));
process.exit(0);
