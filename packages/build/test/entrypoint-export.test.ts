import { describe, expect, it } from "vitest";
import { exportEntrypointByName } from "src/entrypoint-export";

const run = (...lines: string[]) =>
  exportEntrypointByName("index.mjs", lines.join("\n") + "\n");

describe("exportEntrypointByName", () => {
  it("exports a default-exported class under its own name", () => {
    expect(
      run(
        `var Github = class extends WorkerEntrypoint {};`,
        `export { Github as default };`,
      ),
    ).toBe(
      `var Github = class extends WorkerEntrypoint {};\nexport { Github as default };\nexport { Github };\n`,
    );
  });

  it("exports a class from a default class declaration", () => {
    expect(run(`export default class Github {}`)).toBe(
      `export default class Github {}\nexport { Github };\n`,
    );
  });

  it("picks another name when the class's name exports another value", () => {
    expect(
      run(
        `var Github = class {};`,
        `class Room {}`,
        `export { Room as Github, Room as Github_1, Github as default };`,
      ),
    ).toMatch(/export \{ Github as Github_2 \};\n$/);
  });

  it("counts a re-export from an external module as a taken name", () => {
    expect(
      run(
        `var Github = class {};`,
        `export { Github as default };`,
        `export { Thing as Github } from "cloudflare:workers";`,
      ),
    ).toMatch(/export \{ Github as Github_1 \};\n$/);
  });

  it("leaves a module whose class is already exported by name", () => {
    expect(
      run(`var Github = class {};`, `export { Github, Github as default };`),
    ).toBeUndefined();
  });

  it("leaves a module whose default export is an object or a function", () => {
    expect(
      run(`var worker = { fetch() {} };`, `export { worker as default };`),
    ).toBeUndefined();
    expect(
      run(`function handle() {}`, `export { handle as default };`),
    ).toBeUndefined();
  });

  it("leaves a module with no default export", () => {
    expect(run(`export class Room {}`)).toBeUndefined();
  });
});
