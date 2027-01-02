import { afterEach, beforeEach, expect, it } from "vitest";
import { RDSDBProxyTarget, RDSDBProxyTargetGroup } from "src/resources/rds";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const DEFAULTS = {
  MaxConnectionsPercent: 100,
  MaxIdleConnectionsPercent: 50,
  ConnectionBorrowTimeout: 120,
};

let targets: Record<string, any>[];
let pool: Record<string, any>;
/** The health that the next reads return before `AVAILABLE`. */
let health: object[];
let failures: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const busy = () => awsError("InvalidDBProxyStateFault", "Proxy is modifying");

beforeEach(() => {
  targets = [];
  pool = { ...DEFAULTS };
  health = [];
  failures = {};
  fake = fakeDeploys(
    sdkClient("rds", "RDSClient"),
    [RDSDBProxyTarget, RDSDBProxyTargetGroup],
    {
      DescribeDBProxyTargets({ Marker }) {
        failing("DescribeDBProxyTargets");
        // The first page is empty, so that the read has to go on.
        if (!Marker) return { Targets: [], Marker: "next" };
        const TargetHealth = health.shift() ?? { State: "AVAILABLE" };
        return {
          Targets: targets.map((target) =>
            target.Type === "TRACKED_CLUSTER"
              ? target
              : { ...target, TargetHealth },
          ),
        };
      },
      RegisterDBProxyTargets(input) {
        failing("RegisterDBProxyTargets");
        for (const RdsResourceId of input.DBInstanceIdentifiers ?? []) {
          targets.push({ RdsResourceId, Type: "RDS_INSTANCE" });
        }
        for (const cluster of input.DBClusterIdentifiers ?? []) {
          targets.push(
            { RdsResourceId: cluster, Type: "TRACKED_CLUSTER" },
            {
              RdsResourceId: `${cluster}-1`,
              TrackedClusterId: cluster,
              Type: "RDS_INSTANCE",
            },
          );
        }
      },
      DeregisterDBProxyTargets() {
        failing("DeregisterDBProxyTargets");
        if (targets.length === 0) {
          throw awsError("DBProxyTargetNotFoundFault", "", 404);
        }
        targets = [];
      },
      DescribeDBProxyTargetGroups: () => ({
        TargetGroups: [
          {
            TargetGroupName: "default",
            TargetGroupArn: "arn:aws:rds:::target-group:1",
            ConnectionPoolConfig: pool,
          },
        ],
      }),
      ModifyDBProxyTargetGroup({ ConnectionPoolConfig }) {
        failing("ModifyDBProxyTargetGroup");
        // The worst that AWS could do with a setting that is left out.
        pool = { ...DEFAULTS, ...ConnectionPoolConfig };
      },
    },
  );
});

afterEach(() => fake.restore());

const target = (config: object) =>
  fake.deploy(
    () =>
      new RDSDBProxyTarget("database", {
        config: { DBProxyName: "shop", ...config },
      }),
  );
const group = (config: object = {}) =>
  fake.deploy(
    () =>
      new RDSDBProxyTargetGroup("pool", {
        config: {
          DBProxyName: "shop",
          MaxConnectionsPercent: 80,
          MaxIdleConnectionsPercent: 20,
          ...config,
        },
      }),
  );
const calls = () => fake.takeWrites().map(([call]) => call);

it.each([
  [{ DBInstanceIdentifier: "db" }, { DBInstanceIdentifiers: ["db"] }],
  [{ DBClusterIdentifier: "db" }, { DBClusterIdentifiers: ["db"] }],
])("registers %j and waits until the proxy connects", async (config, ids) => {
  health = [{ State: "REGISTERING" }, { State: "UNAVAILABLE" }];
  await target(config);
  await target(config);
  const request = { DBProxyName: "shop", TargetGroupName: "default", ...ids };
  expect(fake.takeWrites()).toEqual([["RegisterDBProxyTargets", request]]);
  await fake.destroy();
  expect(fake.takeWrites()).toEqual([["DeregisterDBProxyTargets", request]]);
  expect(targets).toEqual([]);
});

it("records a target that the proxy can't connect to, and says why", async () => {
  health = Array.from({ length: 40 }, () => ({
    State: "UNAVAILABLE",
    Reason: "AUTH_FAILURE",
    Description: "No secret for the user",
  }));
  await expect(target({ DBInstanceIdentifier: "db" })).rejects.toThrow(
    "AUTH_FAILURE: No secret for the user",
  );
  health = [];
  await target({ DBInstanceIdentifier: "db" });
  expect(calls()).toEqual(["RegisterDBProxyTargets"]);
  await fake.destroy();
  expect(targets).toEqual([]);
}, 30_000);

it("doesn't replace or remove the database of someone else", async () => {
  targets = [{ RdsResourceId: "other", Type: "RDS_INSTANCE" }];
  await expect(target({ DBInstanceIdentifier: "db" })).rejects.toThrow(
    "already connects to other",
  );
  await fake.destroy().catch(() => {});
  expect(calls()).toEqual([]);
  expect(targets).toHaveLength(1);
});

it("waits while the proxy changes", async () => {
  failures = {
    RegisterDBProxyTargets: [busy(), busy()],
    DeregisterDBProxyTargets: [busy()],
  };
  await target({ DBInstanceIdentifier: "db" });
  await fake.destroy();
  expect(targets).toEqual([]);
});

it("registers a target again that RDS removed", async () => {
  await target({ DBInstanceIdentifier: "db" });
  targets = [];
  await target({ DBInstanceIdentifier: "db" });
  expect(targets).toHaveLength(1);
  targets = [];
  await fake.destroy();
});

it("refuses to move the proxy to another database", async () => {
  await target({ DBInstanceIdentifier: "db" });
  await expect(target({ DBInstanceIdentifier: "new" })).rejects.toThrow(
    "A proxy connects to one database",
  );
  expect(calls()).toEqual(["RegisterDBProxyTargets"]);
});

it.each([{}, { DBInstanceIdentifier: "a", DBClusterIdentifier: "b" }])(
  "refuses the target %j",
  async (config) => {
    await expect(target(config)).rejects.toThrow("Set either");
  },
);

it("sets the pool, repairs it, and leaves it when it is removed", async () => {
  await group({ SessionPinningFilters: ["EXCLUDE_VARIABLE_SETS"] });
  const wanted = {
    MaxConnectionsPercent: 80,
    MaxIdleConnectionsPercent: 20,
    ConnectionBorrowTimeout: 120,
    SessionPinningFilters: ["EXCLUDE_VARIABLE_SETS"],
  };
  expect(pool).toEqual(wanted);
  await group({ SessionPinningFilters: ["EXCLUDE_VARIABLE_SETS"] });
  expect(calls()).toEqual(["ModifyDBProxyTargetGroup"]);
  pool.MaxConnectionsPercent = 30;
  await group({ SessionPinningFilters: ["EXCLUDE_VARIABLE_SETS"] });
  expect(pool).toEqual(wanted);
  await group();
  expect(pool.SessionPinningFilters).toEqual([]);
  calls();
  await fake.destroy();
  expect(calls()).toEqual([]);
  expect(pool.MaxConnectionsPercent).toBe(80);
});

it("keeps the initialization query, and never records it", async () => {
  pool.InitQuery = "SET app.token='hunter2'";
  await group();
  await group({ ConnectionBorrowTimeout: 5 });
  expect(pool.InitQuery).toBe("SET app.token='hunter2'");
  const recorded = JSON.stringify([
    await fake.runtime.state.values(),
    fake.events,
  ]);
  expect(recorded).not.toContain("hunter2");
});

it("doesn't overwrite a pool that someone else set", async () => {
  pool = { ...DEFAULTS, MaxConnectionsPercent: 40 };
  await expect(group()).rejects.toThrow("Refusing to overwrite");
  expect(calls()).toEqual([]);
  await group({
    MaxConnectionsPercent: 40,
    MaxIdleConnectionsPercent: 50,
  }).catch(() => {});
  expect(calls()).toEqual([]);
  pool.MaxIdleConnectionsPercent = 20;
  await group({ MaxConnectionsPercent: 40 });
  await group({ MaxConnectionsPercent: 45 });
  expect(pool.MaxConnectionsPercent).toBe(45);
});

it("refuses more idle connections than connections", async () => {
  await expect(group({ MaxIdleConnectionsPercent: 90 })).rejects.toThrow(
    "can't be higher",
  );
  await group();
  await expect(group({ MaxIdleConnectionsPercent: 90 })).rejects.toThrow(
    "can't be higher",
  );
  expect(calls()).toEqual(["ModifyDBProxyTargetGroup"]);
});

it("waits while the proxy changes before it sets the pool", async () => {
  failures.ModifyDBProxyTargetGroup = [busy()];
  await group();
  expect(pool.MaxConnectionsPercent).toBe(80);
});
