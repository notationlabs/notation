import { describe, test, expect } from "vitest";
import { bundle } from "@notation/build/resources";
import { UNKNOWN_AFTER_APPLY, collectResourceGraph } from "@notation/resource";
import { lambda, type NameSafe } from "src/lambda";
import { deployLogGroup } from "./declare";

const code = { type: "file", path: "src/fns/handler.fn.js" } as const;

test("resource ids embed the id", () => {
  const group = lambda({ id: "get-todos", code });
  expect(group.resources.map((r) => r.id).sort()).toEqual(
    [
      "aws:lambda:get-todos",
      "aws:lambda:get-todos:log-group",
      "aws:lambda:get-todos:role-policy",
      "aws:lambda:get-todos:role",
      "std:lambda:get-todos:zip",
    ].sort(),
  );
});

test("the function is created after its log group and the policy that grants writing to it", () => {
  const group = lambda({ id: "todos", code });
  const dependencies = group.fn.getDependencies();
  expect(dependencies).toContain(group.logGroup);
  expect(dependencies).toContain(group.policy);
  expect(group.policy.getDependencies()).toContain(group.logGroup);
  expect(group.logGroup.getDependencies()).toEqual([]);
});

test("the function writes its logs to its log group", async () => {
  const group = lambda({ id: "todos", code });
  group.role.setOutput({ Arn: "arn:role" } as any);
  group.fn.dependencies.zipFile.setOutput({
    filePath: "todos.zip",
    fileSha256: "sha",
  } as any);
  deployLogGroup(group);
  expect((await group.fn.getParams()).LoggingConfig).toEqual({
    LogFormat: "Text",
    LogGroup: "/aws/lambda/todos",
  });
});

test("the function calls the bundle's `handler` export", () => {
  const group = lambda({
    id: "todos",
    code: { type: "file", path: "dist/runtime/todos/index.mjs" },
  });
  expect(group.fn.config.Handler).toBe("index.handler");
});

test("timeout and memory are applied to the function", () => {
  const group = lambda({ id: "todos", code, timeout: 5, memory: 256 });
  expect(group.fn.config).toMatchObject({ Timeout: 5, MemorySize: 256 });
});

test("concurrency adds a reserved concurrency that depends on the function", () => {
  const group = lambda({ id: "todos", code, concurrency: 0 });
  const concurrency = group.resources.find(
    (r) => r.id === "aws:lambda:todos:concurrency",
  );
  expect(concurrency?.config).toEqual({ ReservedConcurrentExecutions: 0 });
  expect(concurrency?.dependencies).toEqual({ lambda: group.fn });
});

test("a function without concurrency has no reserved concurrency", () => {
  const group = lambda({ id: "todos", code });
  expect(
    group.resources.find((r) => r.id === "aws:lambda:todos:concurrency"),
  ).toBeUndefined();
});

test("the policy's role name is unknown at plan before the role is deployed", async () => {
  const group = lambda({ id: "get-todos", code });
  group.policy.contribute({
    PolicyDocument: {
      Statement: [{ Effect: "Allow", Action: ["s3:GetObject"], Resource: "*" }],
    },
  });
  expect(await group.policy.planParams()).toMatchObject({
    RoleName: UNKNOWN_AFTER_APPLY,
  });
  group.role.setOutput({ RoleName: "get-todos-role-1a2b3c4d" } as any);
  expect(await group.policy.planParams()).toMatchObject({
    RoleName: "get-todos-role-1a2b3c4d",
  });
  expect(group.policy.getDependencies()).toContain(group.role);
});

test("the group is identified by the id", () => {
  const group = lambda({ id: "get-todos", code });
  expect(group.id).toBe("get-todos");
  expect(group.fn.group).toEqual({
    type: "Lambda",
    id: "get-todos",
    parents: [],
  });
});

test("the id does not depend on the code path", () => {
  const a = lambda({ id: "fn", code });
  const b = lambda({ id: "fn", code: { ...code, path: "x.js" } });
  expect(a.fn.id).toBe(b.fn.id);
});

test("mixed-case ids are accepted", () => {
  const group = lambda({ id: "todos-getTodos", code });
  expect(group.fn.id).toBe("aws:lambda:todos-getTodos");
});

test("a missing id throws", () => {
  // @ts-expect-error id is required
  expect(() => lambda({ code })).toThrow(/lambda\(\) requires an id/);
});

test.each(["", "has space", "has.dot", "a/b", "é", "a".repeat(65)])(
  "the id %j is rejected",
  (id) => {
    expect(() => lambda({ id: id as any, code })).toThrow(
      /lambda\(\) id|requires an id/,
    );
  },
);

test("the error names the bad id", () => {
  expect(() => lambda({ id: "bad.id" as any, code })).toThrow(
    'Invalid lambda() id "bad.id"',
  );
});

test("64 characters is the limit", () => {
  expect(() => lambda({ id: "a".repeat(64) as any, code })).not.toThrow();
});

test("two lambdas with the same id in one deployment throw", async () => {
  await expect(
    collectResourceGraph(() => {
      lambda({ id: "fn", code });
      lambda({ id: "fn", code });
    }),
  ).rejects.toThrow('Duplicate lambda() id "fn"');
});

test("ids that differ only in case do not clash", async () => {
  const graph = await collectResourceGraph(() => {
    lambda({ id: "myFn", code });
    lambda({ id: "myfn", code });
  });

  expect(graph.resourceGroups.map((group) => group.id)).toEqual([
    "myFn",
    "myfn",
  ]);
});

test("distinct ids in one deployment are fine", async () => {
  const graph = await collectResourceGraph(() => {
    lambda({ id: "a", code });
    lambda({ id: "b", code });
  });
  expect(graph.resourceGroups).toHaveLength(2);
});

test("NameSafe accepts name-safe literals and rejects the rest", () => {
  const ok: NameSafe<"todos-getTodos_2"> = "todos-getTodos_2";
  expect(ok).toBe("todos-getTodos_2");

  lambda({ id: "ok_id-1", code });

  // each rejected call also throws at runtime
  // @ts-expect-error dots are not name-safe
  expect(() => lambda({ id: "bad.id", code })).toThrow();
  // @ts-expect-error spaces are not name-safe
  expect(() => lambda({ id: "bad id", code })).toThrow();
  // @ts-expect-error the empty string is not name-safe
  expect(() => lambda({ id: "", code })).toThrow();
  expect(() =>
    lambda({
      // @ts-expect-error 65 characters is too long
      id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      code,
    }),
  ).toThrow();

  // A template id passes when its fixed parts are name-safe, and a plain
  // string passes. Both are checked at runtime.
  const id: string = "fn";
  expect(lambda({ id, code }).id).toBe("fn");
  expect(lambda({ id: `${id}-worker`, code }).id).toBe("fn-worker");
  // @ts-expect-error dots are not name-safe
  expect(() => lambda({ id: `${id}.worker`, code })).toThrow();
  const bad: string = "bad id";
  expect(() => lambda({ id: bad, code })).toThrow(
    'Invalid lambda() id "bad id"',
  );
});

test("resources declared by the helper are reported at the caller's line", () => {
  const group = lambda({ id: "declared", code });
  for (const resource of group.resources) {
    expect(resource.declaredAt).toMatch(/(^|\/)test\/lambda\.test\.ts:\d+$/);
  }
});

describe("a bundle as the code", () => {
  const handlerBundle = (
    source: string,
    platform: "node" | "workerd" = "node",
  ) =>
    bundle({
      id: "router",
      platform,
      entry: "virtual:main",
      modules: { "virtual:main": source },
    });

  test("the function depends on the bundle, and calls index.<handler>", async () => {
    let group!: ReturnType<typeof lambda>;
    let code!: ReturnType<typeof bundle>;
    const graph = await collectResourceGraph(() => {
      code = handlerBundle(`export const route = async () => "ok";`);
      group = lambda({ id: "router", code, handler: "route" });
    });

    expect(group.fn.config.Handler).toBe("index.route");
    expect(group.fn.dependencies.zipFile).toBe(code);
    expect(code.group).toBeNull();
    expect(group.resources.map((r) => r.id)).not.toContain(
      "std:lambda:router:zip",
    );
    expect(graph.resources).toContain(code);

    code.setOutput({
      ...code.config,
      FilePath: "dist/.bundles/router/index.zip",
      FileSha256: "sha",
      filePath: "dist/.bundles/router/index.zip",
      fileSha256: "sha",
    });
    group.role.setOutput({ Arn: "arn:aws:iam::1:role/r" } as any);
    deployLogGroup(group);
    expect(await group.fn.getParams()).toMatchObject({
      CodeFilePath: "dist/.bundles/router/index.zip",
      CodeSha256: "sha",
    });
  });

  test("a bundle for workerd fails", () => {
    const code = handlerBundle(`export default {};`, "workerd");
    expect(() => lambda({ id: "router", code })).toThrow(
      'lambda({ id: "router" }) takes build:bundle:router as its code, which is built for workerd. Build the bundle with platform: "node".',
    );
  });

  test("a bundle whose entry doesn't export the handler fails", () => {
    const code = handlerBundle(`export const route = async () => "ok";`);
    expect(() => lambda({ id: "router", code })).toThrow(
      'lambda({ id: "router" }) calls the export handler of build:bundle:router, but its entry virtual:main doesn\'t export handler.',
    );
  });

  test("an entry with export * is not checked", () => {
    const code = handlerBundle(`export * from "./handlers";`);
    expect(() => lambda({ id: "router", code })).not.toThrow();
  });

  test("a CommonJS entry is not checked", () => {
    const code = handlerBundle(`exports.route = async () => "ok";`);
    expect(() => lambda({ id: "router", code })).not.toThrow();
  });
});
