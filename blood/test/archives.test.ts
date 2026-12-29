import { createHash, randomBytes } from "node:crypto";
import {
  chmod,
  mkdir,
  readFile,
  stat,
  symlink,
  truncate,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { crc32, inflateRawSync } from "node:zlib";
import { expect, test } from "vitest";
import { engines, using, type Engine } from "./helpers/checks";
import { Project } from "./helpers/project";

function checkZip(bytes: Buffer, name: string, input: Buffer, mode: number) {
  const end = bytes.length - 22;
  expect(bytes.readUInt32LE(end)).toBe(0x06054b50);
  expect(bytes.readUInt16LE(end + 10)).toBe(1);
  const directory = bytes.readUInt32LE(end + 16);
  expect(bytes.readUInt32LE(directory)).toBe(0x02014b50);
  expect(bytes[directory + 5]).toBe(3);
  expect(bytes.readUInt16LE(directory + 40)).toBe(0o100000 | mode);
  expect(bytes.readUInt32LE(directory + 42)).toBe(0);
  expect(bytes.readUInt32LE(0)).toBe(0x04034b50);
  const start = 30 + bytes.readUInt16LE(26) + bytes.readUInt16LE(28);
  for (const [header, path] of [
    [4, 30],
    [directory + 6, directory + 46],
  ] as const) {
    expect(bytes.readUInt16LE(header + 2)).toBe(0x800);
    expect(bytes.readUInt16LE(header + 4)).toBe(8);
    expect(bytes.readUInt32LE(header + 6)).toBe(0x00210000); // 1980-01-01 00:00
    expect(bytes.readUInt32LE(header + 10)).toBe(crc32(input));
    expect(bytes.readUInt32LE(header + 14)).toBe(directory - start);
    expect(bytes.readUInt32LE(header + 18)).toBe(input.length);
    expect(
      bytes.toString("utf8", path, path + bytes.readUInt16LE(header + 22)),
    ).toBe(name);
  }
  expect(inflateRawSync(bytes.subarray(start, directory)).equals(input)).toBe(
    true,
  );
}

test.each(engines)(
  "zip a single file with both engines starting with %s",
  async (first) => {
    await using project = await Project.create();
    const source = join(project.dir, "sample.py");
    const archive = source + ".zip";
    const deploy = async (engine: Engine, TZ: string) => {
      await project.ok(["deploy", "--live", "--no-compile", ...using(engine)], {
        app: "archive",
        env: { TZ },
      });
      return readFile(archive);
    };
    await project.write("sample.py", "print(42)");
    const original = await stat(source);
    const bytes = await deploy(first, "Asia/Tokyo");
    checkZip(bytes, "sample.py", Buffer.from("print(42)"), 0o644);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(
      "13d3e7ff6e0a32c6e4ed0de4df31c196ace8f01046ae33f1ea9cd547ae1cca1e",
    );
    const other = first === "blood" ? "typescript" : "blood";
    await project.destroy("archive", ...using(first));
    await expect(stat(archive)).rejects.toMatchObject({ code: "ENOENT" });
    await chmod(source, 0o755);
    expect(await deploy(other, "America/New_York")).toEqual(bytes);
    expect((await stat(source)).mtimeMs).toBe(original.mtimeMs);
    expect((await stat(source)).mode & 0o777).toBe(0o755);
    await project.write("sample.py", "print(43)");
    checkZip(
      await deploy(first, "UTC"),
      "sample.py",
      Buffer.from("print(43)"),
      0o644,
    );
  },
);

test.each(engines)(
  "package an empty UTF-8 file without archive tools with %s",
  async (engine) => {
    await using project = await Project.create();
    await project.write("nested/é.txt", "");
    if (engine === "typescript") {
      await symlink(process.execPath, join(project.dir, "node"));
    }
    await project.ok(["deploy", "--live", "--no-compile", ...using(engine)], {
      app: "archive source=nested/é.txt",
      env: {
        PATH: project.dir,
        ...(engine === "blood" && { NOTATION_TYPESCRIPT_CLI: "/no-node" }),
      },
    });
    checkZip(
      await readFile(join(project.dir, "nested/é.txt.zip")),
      "é.txt",
      Buffer.alloc(0),
      0o644,
    );
  },
);

test.each(engines)("package a bootstrap with %s", async (engine) => {
  await using project = await Project.create();
  const folder = join(project.dir, ".notation/build/example");
  await mkdir(folder);
  const input = Buffer.alloc(2 * 1024 * 1024);
  for (let i = 0; i < input.length; i++) {
    input[i] = i & 255;
  }
  await writeFile(join(folder, "bootstrap"), input);
  await project.deploy("bootstrap archive-only", ...using(engine));
  const bytes = await readFile(folder + ".zip");
  checkZip(bytes, "bootstrap", input, 0o755);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    "95bc6635753fdaeca49577699235098589fe012b6ace8540e3802fa797497527",
  );
});

test("upload the executable bootstrap only when the ZIP hash changes", async () => {
  await using project = await Project.create();
  const folder = join(project.dir, ".notation/build/example");
  await mkdir(folder);
  const path = join(folder, "bootstrap");
  const archive = folder + ".zip";
  // Info-ZIP 3.0, with the original CLI's timestamp and permissions.
  const previous = Buffer.from(
    "UEsDBAoAAAAAAAAAIQCfm+xuBwAAAAcAAAAJAAAAYm9vdHN0cmFwZXhhbXBsZVBLAQIeAwoAAAAAAAAAIQCfm+xuBwAAAAcAAAAJAAAAAAAAAAEAAADtgQAAAABib290c3RyYXBQSwUGAAAAAAEAAQA3AAAALgAAAAAA",
    "base64",
  );
  const input = Buffer.from("example");
  await writeFile(path, input);
  await writeFile(archive, previous);
  await project.deploy("bootstrap");
  await project.deploy("bootstrap");
  expect(await readFile(archive)).toEqual(previous);
  expect(project.cloud.lambdaUploads).toEqual([previous]);

  await unlink(archive);
  await project.deploy("bootstrap");
  const bytes = await readFile(archive);
  checkZip(bytes, "bootstrap", input, 0o755);
  expect(project.cloud.lambdaUploads).toEqual([previous, bytes]);

  await unlink(archive);
  await project.deploy("bootstrap");
  expect(await readFile(archive)).toEqual(bytes);
  expect(project.cloud.lambdaUploads).toHaveLength(2);

  const changed = Buffer.alloc(1024 * 1024, 0xff);
  await writeFile(path, changed);
  await project.deploy("bootstrap");
  expect(project.cloud.lambdaUploads).toHaveLength(3);
  expect(project.cloud.lambdaUploads[2]!.length).toBeLessThan(4096);
  checkZip(project.cloud.lambdaUploads[2]!, "bootstrap", changed, 0o755);
  expect(project.cloud.unknown).toEqual([]);

  for (const limit of [50, 250]) {
    if (limit === 50) {
      await writeFile(path, randomBytes(51 * 1024 * 1024));
    } else {
      await truncate(path, 250 * 1024 * 1024);
    }
    const result = await project.run(["deploy", "--live", "--no-compile"], {
      app: "bootstrap",
    });
    expect(result.code).toBe(limit === 50 ? 1 : 2);
    expect(result.stderr + result.stdout).toContain(`${limit} MiB`);
    expect(await readFile(archive)).toEqual(project.cloud.lambdaUploads[2]);
    expect(project.cloud.lambdaUploads).toHaveLength(3);
  }
});
