const LABELS = {
  aws: "AWS",
  cloudflare: "Cloudflare",
  lambda: "AWS Lambda",
  sqs: "Amazon SQS",
  "api-gateway": "Amazon API Gateway",
  workers: "Cloudflare Workers",
  kv: "Workers KV",
};

/** Returns the HTML of an icon. The names are the IDs in `icons.svg`. */
export const icon = (name) =>
  `<svg class="icon" role="img" aria-label="${LABELS[name]}"><title>${LABELS[name]}</title><use href="/icons.svg#${name}"/></svg>`;

/** Returns the HTML that puts icons in the gutter of a line of code. */
export const gutter = (names) =>
  names.length ? `<span class="marks">${names.map(icon).join("")}</span>` : "";

export const isIcon = (name) => Object.hasOwn(LABELS, name);

const RESOURCES = [
  ["aws/lambda/", "lambda"],
  ["aws/sqs/", "sqs"],
  ["aws/apiGateway/", "api-gateway"],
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

// Names in Blood code. The first pattern that matches gives the icon.
const PROVIDER_NAMES = [
  [/^aws\.(Lambda|Function)/, "lambda"],
  [/^aws\.(Queue|DeadLetter)/, "sqs"],
  [/^aws\.[aA]pi/, "api-gateway"],
  [/^aws\./, "aws"],
  [/^cloudflare\.(Worker|Endpoint)/, "workers"],
  [/^cloudflare\.Kv/, "kv"],
  [/^cloudflare\./, "cloudflare"],
];
// The functions that the derives write, such as `checkout.lambda`.
const DECLARES = { lambda: "lambda", queue: "sqs", worker: "workers", kv: "kv" };

/** The icon of a full name such as `aws.Queue`, if a provider has it. */
export const providerIcon = (name) => PROVIDER_NAMES.find(([pattern]) => pattern.test(name))?.[1];
const withoutText = (code) => code.replace(/\/\/.*|"(?:\\.|[^"\\\n])*"?/g, " ");

/** The icon of each service that `code` declares, such as `Orders`. */
export function servicesIn(code) {
  const declared = withoutText(code).matchAll(/@derive\(([\w.]+)[^)]*\)\s*pub service (\w+)/g);
  return new Map([...declared].map(([, derive, name]) => [name, providerIcon(derive)]));
}

/** The icon of each variable that a declaration in `code` is assigned to. */
export function variablesIn(code) {
  const variables = new Map();
  const assigned = /\blet (\w+) = (?:((?:aws|cloudflare)\.\w+)|[\w.]+\.(lambda|queue|worker|kv)(?:_with)?\()/g;
  for (const [, name, provided, declares] of withoutText(code).matchAll(assigned)) {
    if (name !== "_") variables.set(name, provided ? providerIcon(provided) : DECLARES[declares]);
  }
  return variables;
}

/** The icons for a line of code, in the order that their names appear. */
export function iconsInLine(line, names) {
  const found = new Set();
  const words = /(?<![\w.])((?:aws|cloudflare)\.\w*)|\.(lambda|queue|worker|kv)(?:_with)?\(|(?<!service )\b(\w+)\b(?!:)/g;
  for (const [, provided, declares, name] of withoutText(line).matchAll(words)) {
    found.add(provided ? providerIcon(provided) : declares ? DECLARES[declares] : names.get(name));
  }
  found.delete(undefined);
  return [...found];
}
