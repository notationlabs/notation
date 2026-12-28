import { spawnSync } from "node:child_process";
import { readFile, stat, symlink } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { engines, using, type Engine } from "./helpers/checks";
import { Project } from "./helpers/project";

const zipInstalled = spawnSync("zip", ["-v"]).status === 0;
test.skipIf(!zipInstalled).each(engines)(
  "zip a single file with both engines starting with %s",
  async (first) => {
    await using project = await Project.create();
    const source = join(project.dir, "sample.py");
    const archive = source + ".zip";
    const deploy = async (engine: Engine) => {
      await project.ok(["deploy", "--live", "--no-compile", ...using(engine)], {
        app: "archive",
        env: engine === "blood" ? { NOTATION_TYPESCRIPT_CLI: "/no-node" } : {},
      });
      return readFile(archive);
    };
    await project.write("sample.py", "print(42)");
    const original = await stat(source);
    const bytes = await deploy(first);
    expect(bytes.subarray(0, 2).toString()).toBe("PK");
    expect(bytes.includes(Buffer.from("sample.py"))).toBe(true);
    const other = first === "blood" ? "typescript" : "blood";
    await project.destroy("archive", ...using(first));
    expect(await deploy(other)).toEqual(bytes);
    expect((await stat(source)).mtimeMs).toBe(original.mtimeMs);
    await project.write("sample.py", "print(43)");
    expect(await deploy(first)).not.toEqual(bytes);
  },
);

test("a missing zip tool identifies the archive and how to fix PATH", async () => {
  await using project = await Project.create();
  await project.write("sample.py", "print(42)");
  for (const program of ["pwd", "env", "mktemp", "chmod", "touch"]) {
    await symlink(join("/usr/bin", program), join(project.dir, program));
  }
  const result = await project.run(["deploy", "--live", "--no-compile"], {
    app: "archive",
    env: { PATH: project.dir, NOTATION_TYPESCRIPT_CLI: "/no-node" },
  });
  expect(result.code).toBe(1);
  expect(result.stdout + result.stderr).toContain("Archive 'sample.py.zip'");
  expect(result.stdout + result.stderr).toContain("'zip' is on PATH");
});
