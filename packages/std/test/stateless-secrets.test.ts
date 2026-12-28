import { execFileSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { setConfigFile } from "@notation/core";
import { statelessRun } from "@notation/reconciler";
import { collectResourceGraph, declareDetached } from "@notation/resource";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { randomKey } from "src/generators";
import { fs, secrets, sources } from "src/stateless";

const scope = { app: "orders", stage: "dev" };
const location = { path: ".env.local", key: "WEBHOOK_KEY" };
let root: string;
let file: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
const read = () => readFileSync(file, "utf8");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "notation-dotenv-"));
  file = join(root, location.path);
  setConfigFile(join(root, "notation.config.ts"));
  git("init", "-q");
  writeFileSync(join(root, ".gitignore"), ".env.local\n");
});

afterEach(() => {
  vi.unstubAllEnvs();
  setConfigFile(undefined);
  rmSync(root, { recursive: true, force: true });
});

async function deploy(declare: () => secrets.Dotenv) {
  let secret: secrets.Dotenv;
  const { resources } = await collectResourceGraph(
    () => {
      secret = declare();
    },
    { mode: "stateless" },
  );
  const run = statelessRun(scope);
  const events: unknown[] = [];
  await run.deploy(resources, (event) => {
    events.push(event);
  });
  const value = await run.credential(secret!.credentials.value);
  expect(
    JSON.stringify([events, resources.map((r) => r.output)]),
  ).not.toContain(value);
  return value;
}

function initialize(initialValue: () => string) {
  return deploy(
    () => new secrets.Dotenv("key", { config: { ...location, initialValue } }),
  );
}

it("generates once and reads back the persisted value without exporting it", async () => {
  const before = process.env.WEBHOOK_KEY;
  const generate = vi.fn(randomKey({ bytes: 32 }));
  const key = await initialize(generate);
  expect(key).toMatch(/^[a-f0-9]{64}$/);
  expect(parseEnv(read()).WEBHOOK_KEY).toBe(key);
  expect(statSync(file).mode & 0o077).toBe(0);
  expect(await initialize(generate)).toBe(key);
  expect(generate).toHaveBeenCalledTimes(1);
  expect(process.env.WEBHOOK_KEY).toBe(before);
});

it("accepts a single lazy generator from the declaring collection", async () => {
  const initialValue = vi.fn(randomKey({ bytes: 32 }));
  let secret: secrets.Dotenv;
  const { resources } = await collectResourceGraph(
    () => {
      secret = new secrets.Dotenv("token", { config: location });
      expect(() =>
        declareDetached(() => secret.contribute({ initialValue })),
      ).toThrow(/outside/);
      // @ts-expect-error A contribution cannot contain a plaintext credential.
      expect(() => secret.contribute({ initialValue: "invalid" })).toThrow(
        /generator/,
      );
      secret.contribute({ initialValue });
      expect(() =>
        secret.contribute({ initialValue: randomKey({ bytes: 16 }) }),
      ).toThrow(/already has/);
    },
    { mode: "stateless" },
  );

  expect(() => secret.contribute({ initialValue })).toThrow(/outside/);
  const ref = secret!.credentials.value;
  await expect(statelessRun(scope).credential(ref)).rejects.toThrow(/not set/);
  expect(initialValue).not.toHaveBeenCalled();

  for (let i = 0; i < 2; i++) {
    const run = statelessRun(scope);
    await run.deploy(resources);
    expect(await run.credential(ref)).toBe(initialValue.mock.results[0].value);
    expect(secret!.output).not.toHaveProperty("initialValue");
    expect(await ref.resource.getParams()).toEqual(location);
  }
  expect(initialValue).toHaveBeenCalledTimes(1);
});

it("allows embedded contributions but rejects malformed inputs", async () => {
  const secret = new secrets.Dotenv("token", { config: location });
  const initialValue = () => "test-input";
  const extra = { initialValue, value: initialValue };

  expect(() => secret.contribute(extra)).toThrow(/initialValue/);
  // @ts-expect-error JavaScript callers can pass null.
  expect(() => secret.contribute(null)).toThrow(/initialValue/);
  secret.contribute({ initialValue });
  await statelessRun(scope).deploy([secret.credentials.value.resource]);
  expect(parseEnv(read()).WEBHOOK_KEY).toBe("test-input");
});

it("can read a destination without a producer but cannot deploy it", async () => {
  writeFileSync(file, "WEBHOOK_KEY=existing\n");
  const secret = new secrets.Dotenv("token", { config: location });
  const ref = secret.credentials.value;
  const run = statelessRun(scope);

  expect(await run.credential(ref)).toBe("existing");
  await expect(run.deploy([ref.resource])).rejects.toThrow(
    /no credential producer/,
  );
  expect(() => secret.contribute({ initialValue: () => "late" })).toThrow(
    /deploy/,
  );
});

it("loads a dependent source inside the graph but not as a standalone read", async () => {
  writeFileSync(join(root, ".env.seed"), "SEED=from-file\n");
  let seed: InstanceType<typeof sources.Dotenv>;
  const { resources } = await collectResourceGraph(
    () => {
      const source = new fs.File("seed-file", {
        config: { filePath: ".env.seed" },
      });
      seed = new sources.Dotenv("seed", {
        config: { path: source.outputRef("filePath"), key: "SEED" },
      });
      new secrets.Dotenv("destination", {
        config: { ...location, value: seed.credentials.value },
      });
    },
    { mode: "stateless" },
  );
  const run = statelessRun(scope);

  await expect(run.credential(seed!.credentials.value)).rejects.toThrow(
    /standalone/,
  );
  await run.deploy(resources.toReversed());
  expect(parseEnv(read()).WEBHOOK_KEY).toBe("from-file");
});

it("checks the destination when a service contributes a generator", async () => {
  await expect(
    collectResourceGraph(
      () => {
        const secret = new secrets.Dotenv("token", { config: location });
        new secrets.Dotenv("other", {
          config: { ...location, initialValue: randomKey({ bytes: 16 }) },
        });
        secret.contribute({ initialValue: randomKey({ bytes: 32 }) });
      },
      { mode: "stateless" },
    ),
  ).rejects.toThrow(/Multiple writers/);
});

it("copies an initial reference only when missing, then follows value updates", async () => {
  const sync = (mode: "initialValue" | "value") =>
    deploy(() => {
      const source = new sources.Env("env", {
        config: { key: "INPUT", track: "scrypt" },
      });
      const ref = source.credentials.value;
      return new secrets.Dotenv("key", {
        config: {
          ...location,
          ...(mode === "value" ? { value: ref } : { initialValue: ref }),
        },
      });
    });
  writeFileSync(file, "# comment\r\nOTHER=value");
  vi.stubEnv("INPUT", "old-token");
  expect(await sync("initialValue")).toBe("old-token");
  expect(read()).toBe("# comment\r\nOTHER=value\r\nWEBHOOK_KEY=old-token\r\n");
  vi.stubEnv("INPUT", undefined);
  expect(await sync("initialValue")).toBe("old-token");
  vi.stubEnv("INPUT", "new # token");
  expect(await sync("value")).toBe("new # token");
  expect(parseEnv(read())).toEqual({
    OTHER: "value",
    WEBHOOK_KEY: "new # token",
  });
  expect(read()).not.toContain("old-token");
  const inode = statSync(file).ino;
  await sync("value");
  expect(statSync(file).ino).toBe(inode);
});

it("reads the destination independently and refreshes a cached value after sync", async () => {
  writeFileSync(file, "WEBHOOK_KEY=previous\n");
  vi.stubEnv("INPUT", undefined);
  const run = statelessRun(scope);
  let secret: secrets.Dotenv;
  const { resources } = await collectResourceGraph(
    () => {
      const source = new sources.Env("env", {
        config: { key: "INPUT", track: "scrypt" },
      });
      secret = new secrets.Dotenv("key", {
        config: { ...location, value: source.credentials.value },
      });
    },
    { mode: "stateless" },
  );

  const ref = secret!.credentials.value;
  expect(await run.credential(ref)).toBe("previous");
  vi.stubEnv("INPUT", "replacement");
  await run.deploy(resources);
  expect(await run.credential(ref)).toBe("replacement");
});

it("never initializes during a credential read", async () => {
  const generate = vi.fn(randomKey({ bytes: 32 }));
  const secret = new secrets.Dotenv("token", {
    config: { ...location, initialValue: generate },
  });
  await expect(
    statelessRun(scope).credential(secret.credentials.value),
  ).rejects.toThrow("not set");
  expect(generate).not.toHaveBeenCalled();
  expect(existsSync(file)).toBe(false);
});

it("reuses a saved key after interruption without acquiring the file lock", async () => {
  writeFileSync(file, "WEBHOOK_KEY=saved\n");
  mkdirSync(`${file}.notation-lock`);
  const generate = vi.fn(randomKey({ bytes: 32 }));
  expect(await initialize(generate)).toBe("saved");
  expect(generate).not.toHaveBeenCalled();
  expect(existsSync(`${file}.notation-lock`)).toBe(true);
});

it("does not persist a blank value or leave a lock after generation fails", async () => {
  await expect(initialize(() => "   ")).rejects.toThrow(/non-empty/);
  expect(existsSync(file)).toBe(false);
  expect(existsSync(`${file}.notation-lock`)).toBe(false);
});

it("checks the literal destination even when its name contains brackets", async () => {
  const path = ".env[1]";
  writeFileSync(join(root, ".gitignore"), ".env*\n");
  const save = () =>
    deploy(
      () =>
        new secrets.Dotenv("token", {
          config: { path, key: "TOKEN", initialValue: () => "fixture" },
        }),
    );
  expect(await save()).toBe("fixture");
  writeFileSync(join(root, path), "");
  git("--literal-pathspecs", "add", "-f", "--", path);
  await expect(save()).rejects.toThrow(/Git/);
});

it.each(["unignored", "tracked", "empty", "symlink", "hardlink", "locked"])(
  "refuses a %s destination before generation",
  async (state) => {
    writeFileSync(file, state === "empty" ? "export WEBHOOK_KEY = ''\n" : "");
    if (state === "tracked") git("add", "-f", location.path);
    if (state === "unignored") writeFileSync(join(root, ".gitignore"), "");
    if (state === "locked") mkdirSync(`${file}.notation-lock`);
    if (state === "hardlink") linkSync(file, join(root, "other"));
    if (state === "symlink") {
      rmSync(file);
      writeFileSync(join(root, "other"), "");
      symlinkSync(join(root, "other"), file);
    }

    const original = read();
    const generate = vi.fn(randomKey({ bytes: 32 }));
    await expect(initialize(generate)).rejects.toThrow(
      /Git|empty|safely|remove .*\.notation-lock and retry/,
    );
    expect(generate).not.toHaveBeenCalled();
    expect(read()).toBe(original);
  },
);

it("says to run git init when the project isn't in a repository", async () => {
  rmSync(join(root, ".git"), { recursive: true });
  const generate = vi.fn(randomKey({ bytes: 32 }));
  await expect(initialize(generate)).rejects.toThrow(/Run git init/);
  expect(generate).not.toHaveBeenCalled();
  expect(existsSync(file)).toBe(false);
});

it("rejects multiple writers to the same key before touching the file", async () => {
  const initialValue = randomKey({ bytes: 16 });
  await expect(
    collectResourceGraph(
      () => {
        new secrets.Dotenv("first", { config: { ...location, initialValue } });
        new secrets.Dotenv("second", {
          config: { ...location, path: "./.env.local", initialValue },
        });
      },
      { mode: "stateless" },
    ),
  ).rejects.toThrow(/Multiple writers/);
  expect(existsSync(file)).toBe(false);
});

it("rejects ambiguous input and continuously generated values", () => {
  const initialValue = randomKey({ bytes: 16 });
  const source = new sources.Env("env", { config: { key: "INPUT" } });
  const generated = { ...location, value: initialValue };
  const both = { ...location, initialValue, value: source.credentials.value };

  expect(() => {
    // @ts-expect-error Generators are create-only.
    new secrets.Dotenv("bad", { config: generated });
  }).toThrow(/value requires/);
  expect(() => {
    // @ts-expect-error A destination has a single producer.
    new secrets.Dotenv("bad", { config: both });
  }).toThrow(/excludes/);
});
