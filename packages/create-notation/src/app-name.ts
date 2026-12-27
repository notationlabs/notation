import path from "node:path";

const templateApp = "notation-starter";

export function toNameSafe(name: string) {
  const safe = path
    .basename(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 32)
    .replace(/^-+|-+$/g, "");
  return safe || "notation-app";
}

/** Sets the app in the starter's `notation.config.ts` source. */
export function setConfigApp(config: string, app: string) {
  if (!config.includes(`app: "${templateApp}"`)) {
    throw new Error(
      `The starter notation.config.ts has no app: "${templateApp}" to replace`,
    );
  }

  return config.replaceAll(templateApp, app);
}

export function setBloodApp(source: string, app: string) {
  if (!source.includes(`name: "${templateApp}"`)) {
    throw new Error(
      `The starter main.blood has no name: "${templateApp}" to replace`,
    );
  }
  return source.replaceAll(templateApp, app);
}
