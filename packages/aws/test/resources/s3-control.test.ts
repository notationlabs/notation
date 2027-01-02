import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  S3ControlAccessGrantsInstance,
  S3ControlAccessPointPolicy,
  S3ControlMultiRegionAccessPoint,
} from "src/resources/s3-control";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

// The engine works through every second of a long wait, also with fake timers.
vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);
vi.mock("src/resources/utils/wait-long", async () => ({
  waitingLong: (await import("src/resources/utils/wait")).waiting,
}));

const AccountId = "123456789012";
const arn = `arn:aws:s3:us-west-2:${AccountId}:access-grants/default`;
const center = (id: string) => `arn:aws:sso:::instance/ssoins-${id}`;

let policies: Record<string, string>;
let instance: any;
let tags: { Key: string; Value: string }[];
let locations: any[];
let grants: { GranteeType: string }[];
let point: any;
let dials: Record<string, number>;
/** The answers for each request that runs in the background, by token. */
let operations: Record<string, any[]>;
let failures: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const liveInstance = () => {
  if (!instance) {
    throw awsError("AccessGrantsInstanceNotExistsError", "No instance", 404);
  }
  return instance;
};
const livePoint = () => {
  if (!point) throw awsError("NoSuchMultiRegionAccessPoint", "No point", 404);
  return point;
};
const running = { RequestStatus: "NEW" };
const done = { RequestStatus: "SUCCEEDED" };
const failed = (Code: string) => ({
  RequestStatus: "FAILED",
  ResponseDetails: { ErrorDetails: { Code, Message: `Reason of ${Code}` } },
});

beforeEach(() => {
  policies = {};
  instance = undefined;
  tags = [];
  locations = [];
  grants = [];
  point = undefined;
  dials = {};
  operations = {};
  failures = {};
  fake = fakeDeploys(
    sdkClient("s3-control", "S3ControlClient"),
    [
      S3ControlAccessGrantsInstance,
      S3ControlAccessPointPolicy,
      S3ControlMultiRegionAccessPoint,
    ],
    {
      GetAccessPointPolicy({ Name }) {
        if (!policies[Name]) {
          throw awsError("NoSuchAccessPointPolicy", "No policy", 404);
        }
        return { Policy: policies[Name] };
      },
      PutAccessPointPolicy({ Name, Policy }) {
        failing("PutAccessPointPolicy");
        policies[Name] = Policy;
      },
      DeleteAccessPointPolicy: ({ Name }) => void delete policies[Name],

      CreateAccessGrantsInstance({ IdentityCenterArn, Tags = [] }) {
        if (instance) throw awsError("AccessGrantsInstanceAlreadyExists");
        instance = {
          AccessGrantsInstanceArn: arn,
          AccessGrantsInstanceId: "default",
          IdentityCenterInstanceArn: IdentityCenterArn,
        };
        tags = Tags;
      },
      GetAccessGrantsInstance: () => liveInstance(),
      AssociateAccessGrantsIdentityCenter({ IdentityCenterArn }) {
        failing("AssociateAccessGrantsIdentityCenter");
        if (liveInstance().IdentityCenterInstanceArn) {
          throw awsError("InvalidRequest");
        }
        instance.IdentityCenterInstanceArn = IdentityCenterArn;
      },
      DissociateAccessGrantsIdentityCenter: () =>
        void delete liveInstance().IdentityCenterInstanceArn,
      ListAccessGrants: ({ GranteeType, NextToken }) =>
        NextToken
          ? {
              AccessGrantsList: grants.filter(
                (grant) => grant.GranteeType === GranteeType,
              ),
            }
          : { AccessGrantsList: [], NextToken: "more" },
      ListAccessGrantsLocations: () => ({
        AccessGrantsLocationsList: locations,
      }),
      DeleteAccessGrantsInstance() {
        if (liveInstance().IdentityCenterInstanceArn || locations.length) {
          throw awsError("AccessGrantsInstanceNotEmptyError");
        }
        instance = undefined;
      },
      ListTagsForResource: () => ({ Tags: tags }),
      TagResource({ Tags }) {
        const keys = Tags.map(({ Key }: any) => Key);
        tags = [...tags.filter(({ Key }) => !keys.includes(Key)), ...Tags];
      },
      UntagResource: ({ TagKeys }) =>
        void (tags = tags.filter(({ Key }) => !TagKeys.includes(Key))),

      CreateMultiRegionAccessPoint({ Details }) {
        failing("CreateMultiRegionAccessPoint");
        if (!operations.create?.at(-1)?.ResponseDetails) {
          point = {
            Name: Details.Name,
            Alias: "abc.mrap",
            Status: "READY",
            policy: null,
          };
          dials = Object.fromEntries(
            Details.Regions.map(({ Bucket }: any) => [Bucket, 100]),
          );
        }
        return { RequestTokenARN: "create" };
      },
      GetMultiRegionAccessPoint() {
        // The point goes some time after the request.
        if (livePoint().readsLeft-- === 0) point = undefined;
        return { AccessPoint: livePoint() };
      },
      DescribeMultiRegionAccessPointOperation({ RequestTokenARN }) {
        const answers = operations[RequestTokenARN] ?? [done];
        return {
          AsyncOperation: answers.length > 1 ? answers.shift() : answers[0],
        };
      },
      GetMultiRegionAccessPointPolicy() {
        if (!livePoint().policy) throw awsError("SomeNewCode", "None", 404);
        return { Policy: { Established: { Policy: point.policy } } };
      },
      PutMultiRegionAccessPointPolicy({ Details }) {
        failing("PutMultiRegionAccessPointPolicy");
        if (!operations.policy?.at(-1)?.ResponseDetails) {
          livePoint().policy = Details.Policy;
        }
        return { RequestTokenARN: "policy" };
      },
      GetMultiRegionAccessPointRoutes: ({ Mrap }) => ({
        Mrap,
        Routes: Object.entries(dials).map(
          ([Bucket, TrafficDialPercentage]) => ({
            Bucket,
            Region: "us-west-2",
            TrafficDialPercentage,
          }),
        ),
      }),
      SubmitMultiRegionAccessPointRoutes({ RouteUpdates }) {
        failing("SubmitMultiRegionAccessPointRoutes");
        for (const route of RouteUpdates) {
          dials[route.Bucket] = route.TrafficDialPercentage;
        }
      },
      DeleteMultiRegionAccessPoint() {
        Object.assign(livePoint(), { Status: "DELETING", readsLeft: 3 });
        return { RequestTokenARN: "delete" };
      },
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);
const records = () => fake.runtime.state.values();
const document = (Action: string) => ({
  Version: "2012-10-17" as const,
  Statement: [
    {
      Effect: "Allow" as const,
      Principal: { AWS: AccountId },
      Action: [Action],
      Resource: [`arn:aws:s3:us-west-2:${AccountId}:accesspoint/shop/object/*`],
    },
  ],
});
/** The form in which S3 returns the policy. */
const rewritten = (Action: string) =>
  JSON.stringify({
    Version: "2012-10-17",
    Statement: {
      ...document(Action).Statement[0],
      Principal: { AWS: `arn:aws:iam::${AccountId}:root` },
      Action,
    },
  });

describe("S3ControlAccessPointPolicy", () => {
  const deploy = (Action = "s3:GetObject") =>
    fake.deploy(
      () =>
        void new S3ControlAccessPointPolicy("policy", {
          config: { AccountId, Name: "shop", Policy: document(Action) },
        }),
    );

  it("settles when S3 returns the policy in another form", async () => {
    await deploy();
    policies.shop = rewritten("s3:GetObject");
    await deploy();
    expect(calls()).toEqual(["PutAccessPointPolicy"]);
    await deploy("s3:PutObject");
    expect(policies.shop).toContain("s3:PutObject");
  });

  it("restores a policy that someone else changed or deleted", async () => {
    await deploy();
    policies.shop = rewritten("s3:*");
    await deploy();
    expect(policies.shop).toContain("s3:GetObject");
    delete policies.shop;
    await deploy();
    expect(policies.shop).toContain("s3:GetObject");
  });

  it("refuses an access point with a policy", async () => {
    policies.shop = rewritten("s3:*");
    await expect(deploy()).rejects.toThrow("already has a policy");
    expect(calls()).toEqual([]);
    expect(await records()).toEqual([]);
  });

  it("deletes the policy", async () => {
    await deploy();
    await fake.destroy();
    expect(policies).toEqual({});
  });
});

describe("S3ControlAccessGrantsInstance", () => {
  type Config = ConstructorParameters<
    typeof S3ControlAccessGrantsInstance
  >[1]["config"];
  const deploy = (config: Partial<Config> = {}) =>
    fake.deploy(
      () =>
        void new S3ControlAccessGrantsInstance("grants", {
          config: { AccountId, ...config },
        }),
    );

  it("creates the instance, and changes its tags", async () => {
    await deploy({ Tags: { team: "shop", stage: "dev" } });
    await deploy({ Tags: { team: "shop", stage: "dev" } });
    expect(calls()).toEqual(["CreateAccessGrantsInstance"]);
    await deploy({ Tags: { team: "mail" } });
    expect(tags).toEqual([{ Key: "team", Value: "mail" }]);
  });

  it("refuses an instance that exists", async () => {
    instance = { AccessGrantsInstanceArn: arn };
    await expect(deploy()).rejects.toThrow("already has an S3 Access Grants");
    expect(await records()).toEqual([]);
  });

  it("links, changes and unlinks Identity Center", async () => {
    await deploy();
    calls();
    await deploy({ IdentityCenterArn: center("1") });
    expect(calls()).toEqual(["AssociateAccessGrantsIdentityCenter"]);
    await deploy({ IdentityCenterArn: center("2") });
    expect(calls()).toEqual([
      "DissociateAccessGrantsIdentityCenter",
      "AssociateAccessGrantsIdentityCenter",
    ]);
    await deploy();
    expect(calls()).toEqual(["DissociateAccessGrantsIdentityCenter"]);
    expect(instance.IdentityCenterInstanceArn).toBeUndefined();
  });

  it("links again after a deploy that only unlinked", async () => {
    await deploy({ IdentityCenterArn: center("1") });
    failures.AssociateAccessGrantsIdentityCenter = [awsError("AccessDenied")];
    await expect(deploy({ IdentityCenterArn: center("2") })).rejects.toThrow(
      "AccessDenied",
    );
    calls();
    await deploy({ IdentityCenterArn: center("2") });
    expect(calls()).toEqual(["AssociateAccessGrantsIdentityCenter"]);
  });

  it("keeps a link of someone else", async () => {
    await deploy();
    instance.IdentityCenterInstanceArn = center("theirs");
    await deploy({ Tags: { team: "shop" } });
    expect(instance.IdentityCenterInstanceArn).toBe(center("theirs"));
  });

  it("refuses to unlink while directory users have grants", async () => {
    await deploy({ IdentityCenterArn: center("1") });
    calls();
    grants = [{ GranteeType: "DIRECTORY_GROUP" }];
    await expect(deploy()).rejects.toThrow("Remove those grants first");
    expect(calls()).toEqual([]);
    grants = [{ GranteeType: "IAM" }];
    await deploy();
    expect(calls()).toEqual(["DissociateAccessGrantsIdentityCenter"]);
  });

  it("unlinks before the delete, but not while there are locations", async () => {
    await deploy({ IdentityCenterArn: center("1") });
    calls();
    locations = [{ LocationScope: "s3://shop/*" }];
    await expect(fake.destroy()).rejects.toThrow("s3://shop/*");
    expect(calls()).toEqual([]);
    expect(instance.IdentityCenterInstanceArn).toBe(center("1"));

    locations = [];
    await fake.destroy();
    expect(calls()).toEqual([
      "DissociateAccessGrantsIdentityCenter",
      "DeleteAccessGrantsInstance",
    ]);
    expect(await records()).toEqual([]);
  });
});

describe("S3ControlMultiRegionAccessPoint", () => {
  type Config = ConstructorParameters<
    typeof S3ControlMultiRegionAccessPoint
  >[1]["config"];
  const route = (Bucket: string, TrafficDialPercentage: 0 | 100) => ({
    Bucket,
    TrafficDialPercentage,
  });
  const deploy = (config: Partial<Config> = {}) =>
    fake.deploy(
      () =>
        void new S3ControlMultiRegionAccessPoint("point", {
          config: {
            AccountId,
            Name: "shop",
            Regions: [{ Bucket: "shop-eu" }, { Bucket: "shop-us" }],
            ...config,
          },
        }),
    );

  it("waits for S3, then sets the policy and the routes", async () => {
    operations.create = [running, running, done];
    operations.policy = [running, done];
    const config = {
      Policy: document("s3:GetObject"),
      Routes: [route("shop-eu", 100), route("shop-us", 0)],
    };
    await deploy(config);
    expect(calls()).toEqual([
      "CreateMultiRegionAccessPoint",
      "PutMultiRegionAccessPointPolicy",
      "SubmitMultiRegionAccessPointRoutes",
    ]);
    expect(dials).toEqual({ "shop-eu": 100, "shop-us": 0 });
    expect((await records())[0]!.output).toMatchObject({
      Alias: "abc.mrap",
      Arn: `arn:aws:s3::${AccountId}:accesspoint/abc.mrap`,
    });
    point.policy = rewritten("s3:GetObject");
    await deploy(config);
    expect(calls()).toEqual([]);
  });

  it("reports a create that failed in the background", async () => {
    operations.create = [
      running,
      failed("MultiRegionAccessPointSameBucketRegion"),
    ];
    await expect(deploy()).rejects.toThrow(
      "Reason of MultiRegionAccessPointSameBucketRegion",
    );
    expect(await records()).toEqual([]);
    operations.create = [failed("MultiRegionAccessPointAlreadyOwnedByYou")];
    await expect(deploy()).rejects.toThrow("can't confirm");
  });

  it("refuses a name that is taken or still being deleted", async () => {
    point = { Name: "shop", Alias: "theirs.mrap", Status: "READY" };
    await expect(deploy()).rejects.toThrow("can't confirm");
    point.Status = "DELETING";
    await expect(deploy()).rejects.toThrow("still deleting");
    expect(calls()).toEqual([]);
  });

  it("records a point that S3 takes too long to create", async () => {
    operations.create = [running];
    const Routes = [route("shop-eu", 0)];
    const first = fake.deploy(() => {
      new S3ControlMultiRegionAccessPoint("point", {
        config: {
          AccountId,
          Name: "shop",
          Regions: [{ Bucket: "shop-eu" }, { Bucket: "shop-us" }],
          Routes,
        },
      });
      failures.SubmitMultiRegionAccessPointRoutes = [awsError("NotReady")];
    });
    await expect(first).rejects.toThrow("couldn't configure it");
    expect(await records()).toHaveLength(1);
    calls();
    await deploy({ Routes });
    expect(calls()).toEqual(["SubmitMultiRegionAccessPointRoutes"]);
  });

  it("reports a policy that S3 refuses, and tries it again later", async () => {
    await deploy();
    calls();
    const Policy = document("s3:GetObject");
    operations.policy = [failed("MalformedPolicy")];
    await expect(deploy({ Policy })).rejects.toThrow("MalformedPolicy");
    operations.policy = [done];
    await deploy({ Policy });
    expect(calls()).toEqual([
      "PutMultiRegionAccessPointPolicy",
      "PutMultiRegionAccessPointPolicy",
    ]);
  });

  it("sends only the routes that differ, and ignores the others", async () => {
    const Routes = [route("shop-eu", 100)];
    await deploy({ Routes });
    dials["shop-us"] = 0;
    calls();
    await deploy({ Routes });
    expect(calls()).toEqual([]);
    dials = { "shop-eu": 0, "shop-us": 100 };
    await deploy({ Routes });
    expect(dials).toEqual({ "shop-eu": 100, "shop-us": 100 });
  });

  it("refuses routes that can't work, and the loss of a setting", async () => {
    await expect(
      deploy({ Routes: [route("shop-eu", 0), route("shop-us", 0)] }),
    ).rejects.toThrow("At least one bucket");
    await expect(deploy({ Routes: [route("other", 100)] })).rejects.toThrow(
      "isn't in Regions",
    );
    const all = {
      Policy: document("s3:GetObject"),
      Routes: [route("shop-eu", 100)],
    };
    await deploy(all);
    calls();
    await expect(deploy({ Routes: all.Routes })).rejects.toThrow(
      "can't remove the policy",
    );
    await expect(deploy({ Policy: all.Policy })).rejects.toThrow(
      "keeps the route of shop-eu",
    );
    await expect(
      deploy({ ...all, Regions: [{ Bucket: "shop-eu" }] }),
    ).rejects.toThrow("can't change the buckets");
    expect(calls()).toEqual([]);
  });

  it("waits until the point is gone", async () => {
    await deploy();
    calls();
    await fake.destroy();
    expect(calls()).toEqual(["DeleteMultiRegionAccessPoint"]);
    expect(point).toBeUndefined();
    expect(await records()).toEqual([]);
  });

  it("keeps the record when the delete fails in the background", async () => {
    await deploy();
    operations.delete = [failed("MultiRegionAccessPointNotReady")];
    await expect(fake.destroy()).rejects.toThrow("couldn't delete shop");
    expect(await records()).toHaveLength(1);
  });
});
