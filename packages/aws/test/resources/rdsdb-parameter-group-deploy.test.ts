import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  RDSDBClusterParameterGroup,
  RDSDBParameterGroup,
} from "src/resources/rds";
import { arnOf, rdsDeploys, refusal, throttled } from "./rds-deploy";

vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

type Live = {
  ParameterName: string;
  ParameterValue?: string;
  ApplyType: string;
  Source: string;
};

const defaults: Live[] = [
  // More than a page, so that the parameters of the test are on a later one.
  ...Array.from({ length: 30 }, (_, index) => ({
    ParameterName: `p${index}`,
    ApplyType: "dynamic",
    Source: "engine-default",
  })),
  {
    ParameterName: "work_mem",
    ParameterValue: "4096",
    ApplyType: "dynamic",
    Source: "engine-default",
  },
  {
    ParameterName: "max_connections",
    ApplyType: "static",
    Source: "system",
  },
];

describe.each([
  {
    Group: RDSDBParameterGroup,
    prefix: "DB",
    arn: "pg",
    resetFlag: { ResetAllParameters: false },
  },
  {
    Group: RDSDBClusterParameterGroup,
    prefix: "DBCluster",
    arn: "cluster-pg",
    resetFlag: {},
  },
] as const)(
  "RDS$prefix parameter group",
  ({ Group, prefix, arn, resetFlag }) => {
    const Name = `${prefix}ParameterGroupName`;
    const call = (verb: string) => `${verb}${prefix}ParameterGroup`;
    const groups = new Map<string, Map<string, Live>>();
    let inUse: boolean;
    let refuseNext: string | undefined;
    let pendingResets: number;

    const find = (input: any) => {
      const found = groups.get(input[Name]);
      if (!found) throw refusal("DBParameterGroupNotFoundFault", 404);
      return found;
    };
    const rds = rdsDeploys(() => ({
      [call("Create")]: (input) => {
        if (groups.has(input[Name])) {
          throw refusal("DBParameterGroupAlreadyExistsFault");
        }
        groups.set(
          input[Name],
          new Map(defaults.map((entry) => [entry.ParameterName, { ...entry }])),
        );
        rds.tags.set(arnOf(arn, input[Name]), input.Tags ?? []);
      },
      [`Describe${prefix}ParameterGroups`]: (input) => {
        find(input);
        return {
          [`${prefix}ParameterGroups`]: [
            {
              [Name]: input[Name],
              [`${prefix}ParameterGroupArn`]: arnOf(arn, input[Name]),
            },
          ],
        };
      },
      [`Describe${prefix}Parameters`]: (input) => {
        const start = Number(input.Marker ?? 0);
        const all = [...find(input).values()];
        return {
          Parameters: all.slice(start, start + 20),
          Marker: start + 20 < all.length ? String(start + 20) : undefined,
        };
      },
      [call("Modify")]: (input) => {
        if (refuseNext) {
          const code = refuseNext;
          refuseNext = undefined;
          throw code === "ThrottlingException" ? throttled() : refusal(code);
        }
        expect(input.Parameters.length).toBeLessThanOrEqual(20);
        for (const { ParameterName, ParameterValue } of input.Parameters) {
          Object.assign(find(input).get(ParameterName)!, {
            ParameterValue,
            Source: "user",
          });
        }
      },
      [call("Reset")]: (input) => {
        if (pendingResets-- > 0) {
          throw refusal(
            "InvalidDBParameterGroupStateFault",
            400,
            "Cannot reset the parameter group because the parameter 'max_connections' has pending changes.",
          );
        }
        for (const { ParameterName } of input.Parameters) {
          const entry = defaults.find(
            (entry) => entry.ParameterName === ParameterName,
          )!;
          find(input).set(ParameterName, { ...entry });
        }
      },
      [call("Delete")]: (input) => {
        find(input);
        if (inUse) throw refusal("InvalidDBParameterGroupStateFault");
        groups.delete(input[Name]);
      },
    }));

    beforeEach(() => {
      groups.clear();
      inUse = false;
      refuseNext = undefined;
      pendingResets = 0;
    });

    const deploy = (config: object = {}) =>
      rds.deploy(() => {
        new (Group as any)("group", {
          config: {
            [Name]: "shop",
            DBParameterGroupFamily: "postgres17",
            Description: "Shop",
            ...config,
          },
        });
      });
    const values = (name = "shop") =>
      Object.fromEntries(
        [...groups.get(name)!.values()]
          .filter(({ Source }) => Source === "user")
          .map((entry) => [entry.ParameterName, entry.ParameterValue]),
      );

    it("makes only the calls that a change needs", async () => {
      await deploy({
        Parameters: [
          { ParameterName: "max_connections", ParameterValue: "50" },
          { ParameterName: "work_mem", ParameterValue: "4096" },
          { ParameterName: "p1", ParameterValue: "1" },
        ],
        Tags: { team: "shop" },
      });
      // The value of work_mem is the default, so it counts as set already.
      expect(rds.writes[1]).toEqual([
        call("Modify"),
        {
          [Name]: "shop",
          Parameters: [
            {
              ParameterName: "max_connections",
              ParameterValue: "50",
              ApplyMethod: "pending-reboot",
            },
            {
              ParameterName: "p1",
              ParameterValue: "1",
              ApplyMethod: "immediate",
            },
          ],
        },
      ]);

      rds.writes = [];
      await deploy({
        Parameters: [
          // In another order and case, and applied in another way.
          {
            ParameterName: "P1",
            ParameterValue: "1",
            ApplyMethod: "pending-reboot",
          },
          { ParameterName: "work_mem", ParameterValue: "8192" },
        ],
        Tags: { team: "web" },
      });
      expect(rds.writes).toEqual([
        [
          call("Reset"),
          {
            [Name]: "shop",
            ...resetFlag,
            Parameters: [
              {
                ParameterName: "max_connections",
                ApplyMethod: "pending-reboot",
              },
            ],
          },
        ],
        [
          call("Modify"),
          {
            [Name]: "shop",
            Parameters: [
              {
                ParameterName: "p1",
                ParameterValue: "1",
                ApplyMethod: "pending-reboot",
              },
              {
                ParameterName: "work_mem",
                ParameterValue: "8192",
                ApplyMethod: "immediate",
              },
            ],
          },
        ],
        [
          "AddTagsToResource",
          {
            ResourceName: arnOf(arn, "shop"),
            Tags: [{ Key: "team", Value: "web" }],
          },
        ],
      ]);
    });

    it("resets what someone else set, and changes more than 20 in parts", async () => {
      const Parameters = Array.from({ length: 25 }, (_, index) => ({
        ParameterName: `p${index}`,
        ParameterValue: "on",
      }));
      await deploy({ Parameters });
      expect(Object.keys(values())).toHaveLength(25);
      expect(rds.calls()).toEqual([
        call("Create"),
        call("Modify"),
        call("Modify"),
      ]);

      Object.assign(groups.get("shop")!.get("work_mem")!, {
        ParameterValue: "1",
        Source: "user",
      });
      groups.get("shop")!.get("p3")!.ParameterValue = "off";
      rds.writes = [];
      await deploy({ Parameters });
      expect(rds.calls()).toEqual([call("Reset"), call("Modify")]);
      expect(rds.writes[1]![1].Parameters).toHaveLength(1);
      rds.writes = [];
      await deploy({ Parameters });
      expect(rds.writes).toEqual([]);

      // Never without a list, which would reset the whole group at once.
      await deploy();
      expect(values()).toEqual({});
      expect(rds.writes.map(([, { Parameters }]) => Parameters.length)).toEqual(
        [20, 5],
      );
    });

    it("deletes a new group whose parameters are refused", async () => {
      refuseNext = "InvalidParameterValue";
      const Parameters = [{ ParameterName: "p1", ParameterValue: "no" }];
      await expect(deploy({ Parameters })).rejects.toThrow(
        "InvalidParameterValue",
      );
      expect(groups.size).toBe(0);
      await deploy({ Parameters });
      expect(values()).toEqual({ p1: "no" });
    });

    it("says that a new group stays when it can't be deleted again", async () => {
      refuseNext = "InvalidParameterValue";
      inUse = true;
      await expect(
        deploy({ Parameters: [{ ParameterName: "p1", ParameterValue: "no" }] }),
      ).rejects.toThrow("couldn't delete it again");
      await expect(deploy()).rejects.toThrow("already exists");
    });

    it("continues a create after RDS limits the requests", async () => {
      refuseNext = "ThrottlingException";
      await deploy({
        Parameters: [{ ParameterName: "p1", ParameterValue: "1" }],
      });
      expect(rds.calls()).toEqual([
        call("Create"),
        call("Modify"),
        call("Modify"),
      ]);
      expect(values()).toEqual({ p1: "1" });
    });

    it("waits until RDS can reset a parameter that was just changed", async () => {
      const Parameters = [
        { ParameterName: "max_connections", ParameterValue: "50" },
      ];
      await deploy({ Parameters });
      pendingResets = 2;
      await deploy({ Tags: { team: "shop" } });
      expect(values()).toEqual({});
      expect(rds.tags.get(arnOf(arn, "shop"))).toHaveLength(1);

      await deploy({ Parameters });
      pendingResets = Infinity;
      await expect(deploy()).rejects.toThrow("has pending changes");
    });

    it("doesn't take over, change or delete a group that has the name", async () => {
      groups.set("shop", new Map());
      await expect(deploy()).rejects.toThrow("already exists");
      await rds.destroy();
      expect(rds.writes).toEqual([]);
    });

    it("creates the new group before it deletes the old one", async () => {
      await deploy();
      rds.writes = [];
      await expect(
        deploy({ DBParameterGroupFamily: "postgres18", Description: "New" }),
      ).rejects.toThrow(
        `RDS can't change DBParameterGroupFamily or Description of the ${prefix === "DB" ? "DB" : "DB cluster"} parameter group shop. Change ${Name} too`,
      );
      expect(rds.writes).toEqual([]);

      await deploy({ [Name]: "shop-18", DBParameterGroupFamily: "postgres18" });
      expect(rds.calls()).toEqual([call("Create"), call("Delete")]);
      expect([...groups.keys()]).toEqual(["shop-18"]);
    });

    it("keeps a group that a database uses", async () => {
      await deploy();
      inUse = true;
      await expect(rds.destroy()).rejects.toThrow("to another group first");
      inUse = false;
      await rds.destroy();
      expect(groups.size).toBe(0);
    });

    it.each([
      [{ [Name]: "Shop" }, "lowercase"],
      [{ [Name]: "default.postgres17" }, "lowercase"],
      [
        { Parameters: [{ ParameterName: "p1", ParameterValue: "" }] },
        "default",
      ],
      [
        {
          Parameters: [
            { ParameterName: "p1", ParameterValue: "1" },
            { ParameterName: "P1", ParameterValue: "2" },
          ],
        },
        "once",
      ],
    ])("refuses %j", async (config, message) => {
      await expect(deploy(config)).rejects.toThrow(message);
      expect(rds.writes).toEqual([]);
    });
  },
);
