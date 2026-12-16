import { describe, expect, it, vi } from "vitest";
import { readOnlyToken } from "test/state-token";
import {
  defineConfig,
  parseConfig,
  resolveModuleGlobs,
} from "src/config/config";

const valid = {
  app: "orders-app",
  entry: "infra/api.ts",
  state: "sqlite",
} as const;

describe("defineConfig", () => {
  it("returns the config", () => {
    const config = {
      ...valid,
      defaultStage: "dev",
    } as const;
    expect(defineConfig(config)).toBe(config);
  });

  it("requires state at compile time", () => {
    // @ts-expect-error
    defineConfig({ app: "orders-app", entry: "infra/api.ts" });
  });

  it("checks names at compile time", () => {
    defineConfig({
      ...valid,
      // @ts-expect-error
      app: "Orders_App",
    });
    defineConfig({
      ...valid,
      // @ts-expect-error
      defaultStage: "dev-",
    });
    defineConfig({
      ...valid,
      // @ts-expect-error
      app: "orders--app",
    });
    defineConfig({
      ...valid,
      // @ts-expect-error
      app: "a".repeat(33) as "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    });
    defineConfig({
      ...valid,
      app: "a".repeat(32) as "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    });
  });

  it("rejects widened strings at compile time", () => {
    const app: string = "orders-app";
    defineConfig({
      ...valid,
      // @ts-expect-error
      app,
    });
  });
});

describe("parseConfig", () => {
  it("accepts a valid config", () => {
    const config = {
      ...valid,
      defaultStage: "dev",
    };
    expect(parseConfig(config)).toBe(config);
  });

  it("accepts explicit stateless deployments", () => {
    const config = defineConfig({
      app: "orders",
      entry: "infra/main.ts",
      state: false,
    });
    expect(parseConfig(config).state).toBe(false);
  });

  it("accepts a remote store origin with a read-only token", () => {
    const state = {
      url: "https://State.Example.com/",
      token: readOnlyToken("test-token"),
    };
    expect(
      parseConfig(
        defineConfig({ app: "orders", entry: "infra/main.ts", state }),
      ).state,
    ).toEqual(state);
  });

  it("requires an explicit token even with NOTATION_STATE_TOKEN set", () => {
    vi.stubEnv("NOTATION_STATE_TOKEN", "unused-token");
    try {
      const state = { url: "https://state.example.com" };
      expect(() => parseConfig({ ...valid, state })).toThrow("state.token");
      expect(() =>
        parseConfig({
          ...valid,
          state: { name: "store", check: vi.fn(), provision: vi.fn() },
        }),
      ).toThrow("state.token");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([
    [undefined, "the default export must be an object"],
    [{ app: "orders-app", entry: "infra/api.ts" }, "set state to false"],
    [
      { ...valid, state: { url: "http://state.example.com" } },
      "state.url must be an HTTPS origin",
    ],
    [
      { ...valid, state: { url: "https://state.example.com/orders" } },
      "state.url must be an HTTPS origin",
    ],
    [
      {
        ...valid,
        state: { url: "https://state.example.com", token: "invalid" },
      },
      "state.token requires a credential reference",
    ],
    [{ ...valid, state: "false" }, "set state to false"],
    [{ ...valid, state: true }, "set state to false"],
    [{ ...valid, app: undefined }, "app undefined is not name-safe"],
    [{ ...valid, app: "Orders_App" }, 'app "Orders_App" is not name-safe'],
    [
      { app: "orders-app", state: "sqlite" },
      "entry must be a path to an entry file",
    ],
    [{ ...valid, entry: "" }, "entry must be a path to an entry file"],
    [{ ...valid, entry: 1 }, "entry must be a path to an entry file"],
    [{ ...valid, defaultStage: "Dev" }, 'defaultStage "Dev" is not name-safe'],
    [
      { ...valid, stage: "dev" },
      'unknown key "stage". Known keys: app, entry, defaultStage, files, state',
    ],
    [{ ...valid, name: "x", entries: {} }, 'unknown keys "name", "entries"'],
    [
      { ...valid, runtimeModules: "runtime/**" },
      'unknown key "runtimeModules"',
    ],
    [
      { ...valid, files: ["infra/**"] },
      "files must be an object with the keys infra, runtime, shared",
    ],
    [
      { ...valid, files: { lib: ["lib/**"] } },
      'unknown key "lib" in files. Known keys: infra, runtime, shared',
    ],
    [
      { ...valid, files: { runtime: ["runtime/**", 1] } },
      "files.runtime must be a glob or an array of globs",
    ],
    [
      { ...valid, files: { shared: "" } },
      "files.shared must be a glob or an array of globs",
    ],
    [
      { ...valid, files: { infra: ["!infra/**/*.test.ts"] } },
      'files.infra has only globs that start with "!", so it matches no file',
    ],
  ])("rejects %j", (config, message) => {
    expect(() => parseConfig(config)).toThrow(
      `Invalid notation.config.ts: ${message}`,
    );
  });

  it("accepts each kind of files as a glob, an array of globs or no globs", () => {
    for (const globs of [
      "runtime/**",
      ["runtime/**", "jobs/*.ts", "!jobs/*.test.ts"],
      [],
    ]) {
      const config = { ...valid, files: { runtime: globs } };
      expect(parseConfig(config)).toBe(config);
    }
  });

  it("accepts a kind of files that is set to undefined", () => {
    const config = { ...valid, files: { infra: undefined } };
    expect(parseConfig(config)).toBe(config);
    expect(resolveModuleGlobs(config)).toEqual({});
  });

  it("names the given config file in errors", () => {
    expect(() =>
      parseConfig({ app: "orders-app", state: "sqlite" }, "jobs.config.ts"),
    ).toThrow("Invalid jobs.config.ts: entry must be a path to an entry file");
  });
});

describe("resolveModuleGlobs", () => {
  it("leaves out the kinds that the config doesn't set", () => {
    expect(resolveModuleGlobs(valid)).toEqual({});
    expect(
      resolveModuleGlobs({ ...valid, files: { shared: ["lib/**"] } }),
    ).toEqual({ shared: ["lib/**"] });
  });

  it("returns a single glob as an array", () => {
    expect(
      resolveModuleGlobs({ ...valid, files: { runtime: "functions/**" } }),
    ).toEqual({ runtime: ["functions/**"] });
  });
});
