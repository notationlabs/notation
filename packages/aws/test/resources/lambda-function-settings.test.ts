import { createRequire } from "node:module";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { lambda } from "src/resources";
import { refusal, useFakeAws } from "../fake-aws";

vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

const {
  LambdaFunctionEventInvokeConfig,
  LambdaLayerVersionPermission,
  LambdaProvisionedConcurrencyConfig,
  LambdaResourcePolicy,
} = lambda;

const require = createRequire(import.meta.url);
const { LambdaClient } = createRequire(
  require.resolve("@notation/blueprints-aws-lambda"),
)("@aws-sdk/client-lambda");

const missing = (name = "ResourceNotFoundException") => refusal(name, 404);
const lostReply = () => refusal("TimeoutError", 500, "socket hang up");

/** Runs after a call has applied, to lose its answer or change something. */
let afterwards: Record<string, () => void>;
const applied = (call: string) => {
  const hook = afterwards[call];
  delete afterwards[call];
  hook?.();
};

let invokeConfigs: Map<string, any>;
type Allocation = { requested: number; allocated: number; states: string[] };
let allocations: Map<string, Allocation>;
/** The states that the next allocation goes through. */
let nextStates: string[];
let layerStatements: any[];
let policy: { document: any; revision: number } | undefined;

const idOf = ({ FunctionName, Qualifier = "" }: any) =>
  `${FunctionName}:${Qualifier}`;
const existing = <T>(value: T | undefined, error = missing()): T => {
  if (value === undefined) throw error;
  return value;
};
const checkRevision = (RevisionId?: string) => {
  if (RevisionId !== undefined && RevisionId !== String(policy?.revision)) {
    throw refusal("PreconditionFailedException", 412);
  }
};

const aws = useFakeAws({
  client: LambdaClient,
  classes: [
    LambdaFunctionEventInvokeConfig,
    LambdaLayerVersionPermission,
    LambdaProvisionedConcurrencyConfig,
    LambdaResourcePolicy,
  ],
  answers: {
    GetFunctionEventInvokeConfig: (input) => ({
      ...existing(invokeConfigs.get(idOf(input))),
    }),
    PutFunctionEventInvokeConfig(input) {
      const { FunctionName, Qualifier, DestinationConfig, ...rest } = input;
      invokeConfigs.set(idOf(input), {
        ...rest,
        // AWS answers with a destination that isn't set as an empty object.
        DestinationConfig: {
          OnSuccess: {},
          OnFailure: {},
          ...DestinationConfig,
        },
      });
      applied("PutFunctionEventInvokeConfig");
    },
    DeleteFunctionEventInvokeConfig(input) {
      if (!invokeConfigs.delete(idOf(input))) throw missing();
    },

    GetProvisionedConcurrencyConfig(input) {
      const live = existing(
        allocations.get(idOf(input)),
        missing("ProvisionedConcurrencyConfigNotFoundException"),
      );
      const Status =
        live.states.length > 1 ? live.states.shift() : live.states[0];
      return {
        RequestedProvisionedConcurrentExecutions: live.requested,
        AllocatedProvisionedConcurrentExecutions:
          Status === "READY" ? live.requested : live.allocated,
        Status,
        ...(Status === "FAILED" && { StatusReason: "Out of capacity" }),
      };
    },
    PutProvisionedConcurrencyConfig(input) {
      allocations.set(idOf(input), {
        requested: input.ProvisionedConcurrentExecutions,
        allocated: 0,
        states: [...nextStates],
      });
      applied("PutProvisionedConcurrencyConfig");
    },
    DeleteProvisionedConcurrencyConfig(input) {
      if (!allocations.delete(idOf(input))) throw missing();
    },

    GetLayerVersionPolicy() {
      if (layerStatements.length === 0) throw missing();
      return { Policy: JSON.stringify({ Statement: layerStatements }) };
    },
    AddLayerVersionPermission(input) {
      if (layerStatements.some(({ Sid }) => Sid === input.StatementId)) {
        throw refusal("ResourceConflictException", 409, "already exists");
      }
      layerStatements.push({
        Sid: input.StatementId,
        Effect: "Allow",
        Principal: input.Principal,
        Action: input.Action,
      });
      applied("AddLayerVersionPermission");
    },
    RemoveLayerVersionPermission({ StatementId }) {
      const left = layerStatements.filter(({ Sid }) => Sid !== StatementId);
      if (left.length === layerStatements.length) throw missing();
      layerStatements = left;
    },

    GetResourcePolicy() {
      applied("before GetResourcePolicy");
      const { document, revision } = existing(policy);
      return { Policy: JSON.stringify(document), RevisionId: String(revision) };
    },
    PutResourcePolicy({ Policy, RevisionId }) {
      applied("before PutResourcePolicy");
      checkRevision(RevisionId);
      policy = {
        document: JSON.parse(Policy),
        revision: (policy?.revision ?? 0) + 1,
      };
      applied("PutResourcePolicy");
    },
    DeleteResourcePolicy({ RevisionId }) {
      checkRevision(RevisionId);
      existing(policy);
      policy = undefined;
    },
  },
});

beforeEach(() => {
  afterwards = {};
  invokeConfigs = new Map();
  allocations = new Map();
  nextStates = ["READY"];
  layerStatements = [];
  policy = undefined;
});

/** Returns the calls since the last time that change something. */
const takeWrites = () => {
  const writes = aws.writes();
  aws.calls.length = 0;
  return writes;
};

const queue = "arn:aws:sqs:us-west-2:123456789012:failed";

describe("LambdaFunctionEventInvokeConfig", () => {
  const deploy = (config: Record<string, unknown> = {}) =>
    aws.deploy(() => {
      new LambdaFunctionEventInvokeConfig("async", {
        config: {
          FunctionName: "shop",
          Qualifier: "live",
          MaximumRetryAttempts: 0,
          DestinationConfig: { OnFailure: { Destination: queue } },
          ...config,
        },
      });
    });

  it("makes no change for the empty destinations that AWS returns", async () => {
    await deploy();
    expect(takeWrites()).toEqual(["PutFunctionEventInvokeConfig"]);
    await deploy();
    expect(takeWrites()).toEqual([]);
  });

  it("removes what the config has dropped, and keeps what someone added", async () => {
    await deploy();
    await deploy({
      DestinationConfig: undefined,
      MaximumRetryAttempts: undefined,
      MaximumEventAgeInSeconds: 60,
    });
    expect(invokeConfigs.get("shop:live")).toEqual({
      MaximumRetryAttempts: 2,
      MaximumEventAgeInSeconds: 60,
      DestinationConfig: { OnSuccess: {}, OnFailure: {} },
    });
    invokeConfigs.get("shop:live").DestinationConfig.OnSuccess = {
      Destination: queue,
    };
    invokeConfigs.get("shop:live").MaximumRetryAttempts = 1;
    await deploy({
      DestinationConfig: undefined,
      MaximumRetryAttempts: undefined,
      MaximumEventAgeInSeconds: 60,
    });
    expect(invokeConfigs.get("shop:live")).toEqual({
      MaximumRetryAttempts: 2,
      MaximumEventAgeInSeconds: 60,
      DestinationConfig: { OnSuccess: { Destination: queue }, OnFailure: {} },
    });
  });

  it("sends the defaults when the config has no setting, as Lambda refuses none", async () => {
    await deploy({
      MaximumRetryAttempts: undefined,
      DestinationConfig: undefined,
    });
    expect(invokeConfigs.get("shop:live")).toMatchObject({
      MaximumRetryAttempts: 2,
      MaximumEventAgeInSeconds: 21_600,
    });
    takeWrites();
    await deploy({
      MaximumRetryAttempts: undefined,
      DestinationConfig: undefined,
    });
    expect(takeWrites()).toEqual([]);
  });

  it.each([{ Qualifier: "next" }, { FunctionName: "orders" }])(
    "refuses to move to %j, which would drop the destination",
    async (change) => {
      await deploy();
      takeWrites();
      await expect(deploy(change)).rejects.toThrow(
        "failed events without a destination would be lost",
      );
      expect(takeWrites()).toEqual([]);
    },
  );

  it("sends no qualifier for the function itself", async () => {
    await deploy({ Qualifier: "$LATEST" });
    expect([...invokeConfigs.keys()]).toEqual(["shop:"]);
    await aws.destroy();
    expect(invokeConfigs.size).toBe(0);
  });

  it("refuses a config that exists, also after a lost answer", async () => {
    invokeConfigs.set("shop:live", { MaximumRetryAttempts: 1 });
    await expect(deploy()).rejects.toThrow("already exists");
    expect(takeWrites()).toEqual([]);

    invokeConfigs.clear();
    afterwards.PutFunctionEventInvokeConfig = () => {
      throw lostReply();
    };
    await expect(deploy()).rejects.toThrow();
    takeWrites();
    await expect(deploy()).rejects.toThrow("already exists");
    expect(takeWrites()).toEqual([]);
  });

  it("creates it again after someone deleted it, and deletes one that is gone", async () => {
    await deploy();
    invokeConfigs.clear();
    await deploy();
    expect(invokeConfigs.size).toBe(1);
    invokeConfigs.clear();
    await aws.destroy();
  });

  it("refuses an ARN, a qualified name and empty destinations", async () => {
    for (const config of [
      { FunctionName: "arn:aws:lambda:us-west-2:123456789012:function:shop" },
      { FunctionName: "shop:live" },
      { DestinationConfig: {} },
      { DestinationConfig: { OnFailure: {} } },
    ]) {
      await expect(deploy(config)).rejects.toThrow();
    }
    expect(aws.calls).toEqual([]);
  });
});

describe("LambdaProvisionedConcurrencyConfig", () => {
  const deploy = (ProvisionedConcurrentExecutions = 5, Qualifier = "live") =>
    aws.deploy(() => {
      new LambdaProvisionedConcurrencyConfig("ready", {
        config: {
          FunctionName: "shop",
          Qualifier,
          ProvisionedConcurrentExecutions,
        },
      });
    });

  it("waits for a create and an update, and sends each once", async () => {
    nextStates = ["IN_PROGRESS", "IN_PROGRESS", "READY"];
    await deploy();
    expect(allocations.get("shop:live")!.states).toEqual(["READY"]);
    await deploy(6);
    expect(allocations.get("shop:live")!.states).toEqual(["READY"]);
    expect(takeWrites()).toEqual([
      "PutProvisionedConcurrencyConfig",
      "PutProvisionedConcurrencyConfig",
    ]);
    await aws.destroy();
    expect(allocations.size).toBe(0);
  });

  it.each([[["IN_PROGRESS", "FAILED"]], [["FAILED"]]])(
    "fails a create that goes through %j, and keeps owning the config",
    async (states) => {
      nextStates = states;
      await expect(deploy()).rejects.toThrow("Out of capacity");
      // The next deploy asks again, also for the same number.
      await expect(deploy()).rejects.toThrow("Out of capacity");
      nextStates = ["READY"];
      await deploy(2);
      expect(allocations.get("shop:live")!.requested).toBe(2);
      await aws.destroy();
      expect(allocations.size).toBe(0);
    },
  );

  it("makes a failed update again", async () => {
    await deploy();
    nextStates = ["IN_PROGRESS", "FAILED"];
    await expect(deploy(50)).rejects.toThrow("Out of capacity");
    takeWrites();
    nextStates = ["READY"];
    await deploy(50);
    expect(takeWrites()).toEqual(["PutProvisionedConcurrencyConfig"]);
    await deploy(50);
    expect(takeWrites()).toEqual([]);
  });

  it("refuses a config that exists, and $LATEST", async () => {
    allocations.set("shop:live", {
      requested: 1,
      allocated: 1,
      states: ["READY"],
    });
    await expect(deploy()).rejects.toThrow("already exists");
    await expect(deploy(1, "$LATEST")).rejects.toThrow();
    expect(takeWrites()).toEqual([]);
  });
});

describe("LambdaLayerVersionPermission", () => {
  const deploy = (config: Record<string, unknown> = {}) =>
    aws.deploy(() => {
      new LambdaLayerVersionPermission("share", {
        config: {
          LayerName: "fonts",
          VersionNumber: 3,
          StatementId: "partner",
          Principal: "123456789012",
          ...config,
        },
      });
    });

  it("adds and removes only its own statement", async () => {
    layerStatements = [{ Sid: "other" }];
    await deploy();
    expect(layerStatements[1]).toMatchObject({
      Sid: "partner",
      Action: "lambda:GetLayerVersion",
    });
    takeWrites();
    await deploy();
    expect(takeWrites()).toEqual([]);
    await aws.destroy();
    expect(layerStatements).toEqual([{ Sid: "other" }]);
  });

  it("never takes over a statement, also after a lost answer", async () => {
    layerStatements = [{ Sid: "partner" }];
    await expect(deploy()).rejects.toThrow("already exists");
    await aws.destroy();
    expect(layerStatements).toHaveLength(1);

    layerStatements = [];
    afterwards.AddLayerVersionPermission = () => {
      throw lostReply();
    };
    await expect(deploy()).rejects.toThrow();
    await expect(deploy()).rejects.toThrow("already exists");
  });

  it("adds the statement again after someone removed it", async () => {
    await deploy();
    layerStatements = [];
    await deploy();
    expect(layerStatements).toHaveLength(1);
    layerStatements = [];
    await aws.destroy();
  });

  it.each([{ Principal: "*" }, { VersionNumber: 4 }, { StatementId: "new" }])(
    "refuses a change to %j, which would take access away",
    async (change) => {
      await deploy();
      takeWrites();
      await expect(deploy(change)).rejects.toThrow(
        "take the layer version away from those who can use it now",
      );
      expect(takeWrites()).toEqual([]);
    },
  );
});

describe("LambdaResourcePolicy", () => {
  const ResourceArn = "arn:aws:lambda:us-west-2:123456789012:function:shop";
  const statement = (Sid: string | undefined, account = "123456789012") => ({
    ...(Sid && { Sid }),
    Effect: "Allow" as const,
    Principal: { AWS: account },
    Action: "lambda:InvokeFunction",
    Resource: ResourceArn,
  });
  const deploy = (...statements: ReturnType<typeof statement>[]) =>
    aws.deploy(() => {
      new LambdaResourcePolicy("policy", {
        config: {
          ResourceArn,
          Policy: { Version: "2012-10-17", Statement: statements },
        },
      });
    });
  const sids = () =>
    policy?.document.Statement.map(({ Sid }: { Sid: string }) => Sid);

  it("repairs its statements, but ignores another form of them", async () => {
    await deploy(statement("a"), statement("b"));
    takeWrites();
    const [a, b] = policy!.document.Statement;
    policy!.document.Statement = [
      b,
      { ...a, Principal: { AWS: "arn:aws:iam::123456789012:root" } },
    ];
    await deploy(statement("a"), statement("b"));
    expect(takeWrites()).toEqual([]);

    policy!.document.Statement = [{ ...a, Principal: "*" }];
    await deploy(statement("a"), statement("b"));
    expect(policy!.document.Statement).toEqual([a, b]);
  });

  it("removes a statement of its own, but none of another tool", async () => {
    await deploy(statement("a"), statement("b"));
    await deploy(statement("a"));
    expect(sids()).toEqual(["a"]);
    takeWrites();

    policy!.document.Statement.push(statement("console"));
    await expect(deploy(statement("a"))).rejects.toThrow("console");
    await expect(deploy(statement("c"))).rejects.toThrow("console");
    await expect(aws.destroy()).rejects.toThrow("console");
    expect(takeWrites()).toEqual([]);
    expect(sids()).toEqual(["a", "console"]);

    // The statement can move into the code, and then belongs to this resource.
    await deploy(statement("a"), statement("console"));
    await aws.destroy();
    expect(policy).toBeUndefined();
  });

  // Another tool can add a statement before deploy has read its own write.
  describe.each(["create", "update"])("after the put of %s", (write) => {
    const addConsole = () => {
      policy!.document.Statement.push(statement("console"));
      policy!.revision++;
    };
    const ours = write === "create" ? ["a"] : ["a", "b"];
    const deployOurs = () => deploy(...ours.map((sid) => statement(sid)));
    const expectRefusals = async () => {
      takeWrites();
      await expect(aws.destroy()).rejects.toThrow("console");
      await expect(deployOurs()).rejects.toThrow("console");
      await expect(deploy(statement("c"))).rejects.toThrow("console");
      await expect(aws.destroy()).rejects.toThrow("console");
      expect(takeWrites()).toEqual([]);
      expect(sids()).toEqual([...ours, "console"]);

      // Without the other statement, deploy still knows its own.
      policy!.document.Statement.pop();
      await deployOurs();
      await aws.destroy();
      expect(policy).toBeUndefined();
    };

    it("refuses to remove a statement that was added before the read", async () => {
      if (write === "update") await deploy(statement("a"));
      afterwards.PutResourcePolicy = addConsole;
      await deployOurs();
      expect(sids()).toEqual([...ours, "console"]);
      await expectRefusals();
    });

    it("refuses to remove a statement that was added after a failed read", async () => {
      if (write === "update") await deploy(statement("a"));
      afterwards.PutResourcePolicy = () => {
        afterwards["before GetResourcePolicy"] = () => {
          throw refusal("AccessDeniedException", 403);
        };
      };
      await expect(deployOurs()).rejects.toThrow("AccessDeniedException");
      expect(sids()).toEqual(ours);
      addConsole();
      await expectRefusals();
    });
  });

  it("checks again when the policy changes before the write", async () => {
    await deploy(statement("a"));
    afterwards["before PutResourcePolicy"] = () => {
      policy!.document.Statement.push(statement("console"));
      policy!.revision++;
    };
    await expect(deploy(statement("a"), statement("b"))).rejects.toThrow(
      "console",
    );
    expect(sids()).toEqual(["a", "console"]);
  });

  it("refuses a policy that exists, also after a lost answer", async () => {
    policy = { document: { Statement: [statement("other")] }, revision: 1 };
    await expect(deploy(statement("a"))).rejects.toThrow("already exists");
    await aws.destroy();
    expect(sids()).toEqual(["other"]);

    policy = undefined;
    afterwards.PutResourcePolicy = () => {
      throw lostReply();
    };
    await expect(deploy(statement("a"))).rejects.toThrow();
    await expect(deploy(statement("b"))).rejects.toThrow("already exists");
    expect(sids()).toEqual(["a"]);
  });

  it("refuses to move to another function, which would take access away", async () => {
    await deploy(statement("a"));
    takeWrites();
    await expect(
      aws.deploy(() => {
        new LambdaResourcePolicy("policy", {
          config: {
            ResourceArn: `${ResourceArn}:live`,
            Policy: { Version: "2012-10-17", Statement: [statement("a")] },
          },
        });
      }),
    ).rejects.toThrow("take access away from those who have it now");
    expect(takeWrites()).toEqual([]);
  });

  it("needs a different Sid in each statement", async () => {
    await expect(deploy(statement(undefined))).rejects.toThrow("Sid");
    await expect(deploy(statement("a"), statement("a"))).rejects.toThrow("Sid");
  });
});
