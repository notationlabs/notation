// The icons are in the folder `icons`:
// - AWS services: AWS Architecture Icons, from the npm package aws-icons 3.3.0.
// - Workers and KV: github.com/cloudflare/cloudflare-docs, src/icons, in
//   Cloudflare's orange.
// - AWS and Cloudflare: the npm package @iconify-json/logos 1.2.21. The letters
//   of `aws.svg` have the color of the text around it. In code, the icon is a
//   CSS background, which has no such color, so dark mode uses `aws-dark.svg`.
// - The files, library and close icons: github.com/microsoft/vscode-codicons.
// - Folders: Heroicons 1.
// - The logo: the main site, notation-web/views/logo.tsx.
const LABELS = {
  aws: "AWS",
  cloudflare: "Cloudflare",
  lambda: "AWS Lambda",
  sqs: "Amazon SQS",
  "api-gateway": "Amazon API Gateway",
  eventbridge: "Amazon EventBridge",
  workers: "Cloudflare Workers",
  kv: "Workers KV",
};

/** Returns the HTML of an icon. `name` is a file in `icons`. */
export const icon = (name) =>
  `<svg class="icon" role="img" aria-label="${LABELS[name]}"><title>${LABELS[name]}</title><use href="/icons/${name}.svg#icon"/></svg>`;

/** Returns the HTML of an icon that only decorates the text next to it. */
export const glyph = (name) =>
  `<svg class="glyph ${name}" aria-hidden="true"><use href="/icons/${name}.svg#icon"/></svg>`;

export const isIcon = (name) => Object.hasOwn(LABELS, name);

const RESOURCES = [
  ["aws/lambda/", "lambda"],
  ["aws/sqs/", "sqs"],
  ["aws/apiGateway/", "api-gateway"],
  ["aws/eventBridge/", "eventbridge"],
  ["aws/", "aws"],
  ["cloudflare/workers/", "workers"],
  ["cloudflare/kv/", "kv"],
  ["cloudflare/", "cloudflare"],
];

/** The provider and the service of a resource type such as `aws/sqs/Queue`. */
export function iconsOf(type) {
  const service = RESOURCES.find(([prefix]) => type.startsWith(prefix))?.[1];
  return service && { service, provider: type.split("/")[0] };
}

const PROVIDED = {
  "aws.Infra": "aws",
  "aws.Lambda": "lambda",
  "aws.Queue": "sqs",
  "aws.queue": "sqs",
  "aws.api": "api-gateway",
  "aws.EventBus": "eventbridge",
  "aws.default_event_bus": "eventbridge",
  "cloudflare.Infra": "cloudflare",
  "cloudflare.Worker": "workers",
  "cloudflare.Rpc": "workers",
  "cloudflare.Tail": "workers",
  "cloudflare.Object": "workers",
  "cloudflare.Kv": "kv",
};
// The functions that the derives write, such as `checkout.lambda`.
const DECLARES = { lambda: "lambda", queue: "sqs", event_bus: "eventbridge", worker: "workers", object: "workers", rpc: "workers", tail: "workers", kv: "kv" };

/**
 * Matches the names in code that get an icon. Only names that bring in a
 * provider or declare something get one. Uses such as `Orders.send` don't.
 */
export const MARKED = new RegExp(
  `(?<![\\w.])(?:${Object.keys(PROVIDED).join("|").replaceAll(".", "\\.")})\\b(?!\\(header)` +
  `|(?<=\\.)(?:${Object.keys(DECLARES).join("|")})(?:_with)?(?=\\()`,
);

/** The icon of a name that `MARKED` matches. */
export const markOf = (name) => PROVIDED[name] ?? DECLARES[name.replace("_with", "")];
