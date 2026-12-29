import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setConfigFile } from "@notation/core";
import { deployStateless } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { expect, it, vi } from "vitest";
import { fs, sources } from "src/stateless";

const scope = { app: "test", stage: "dev" };

it("File reads the bytes on each deployment", async () => {
  const root = mkdtempSync(join(tmpdir(), "stateless-file-"));
  setConfigFile(join(root, "notation.config.ts"));
  const read = async () => {
    const { resources } = await collectResourceGraph(
      () => {
        new fs.File("file", { config: { filePath: "file.txt" } });
      },
      { mode: "stateless" },
    );
    await deployStateless(resources, scope);
    return resources[0].output;
  };

  try {
    const path = join(root, "file.txt");
    writeFileSync(path, "abc");
    expect(await read()).toMatchObject({
      fileSha256: "ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=",
    });
    writeFileSync(path, "");
    expect(await read()).toMatchObject({
      fileSha256: "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=",
    });
  } finally {
    setConfigFile(undefined);
    rmSync(root, { recursive: true, force: true });
  }
});

it("Env can report a declared revision without loading its value", async () => {
  vi.stubEnv("TEST_STATELESS_VALUE", undefined);

  try {
    const { resources } = await collectResourceGraph(
      () => {
        new sources.Env("value", {
          config: { key: "TEST_STATELESS_VALUE", version: "v2" },
        });
      },
      { mode: "stateless" },
    );
    await deployStateless(resources, scope);
    expect(resources[0].output).toMatchObject({
      revision: "v2",
      value: { $credential: { resource: "std:env:value" } },
    });
  } finally {
    vi.unstubAllEnvs();
  }
});
