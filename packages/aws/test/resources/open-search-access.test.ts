import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  OpenSearchPackageAssociation,
  OpenSearchVpcEndpoint,
} from "src/resources/opensearch";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

let live: Record<string, any> | undefined;
/** The states that the next reads return before the last one. */
let states: string[];
let failures: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;
const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const calls = () => fake.takeWrites().map(([call]) => call);
const status = (settled: string) => {
  const next = states.shift() ?? settled;
  if (next === "GONE") live = undefined;
  return next;
};

beforeEach(() => {
  live = undefined;
  states = [];
  failures = {};
});
afterEach(() => fake.restore());

describe("OpenSearchVpcEndpoint", () => {
  const id = "aos-0123456789abcdef0";
  const DomainArn = "arn:aws:es:us-west-2:123456789012:domain/shop";
  const VpcOptions = { SubnetIds: ["subnet-1"], SecurityGroupIds: ["sg-1"] };
  type Options = { SubnetIds: string[]; SecurityGroupIds?: string[] };
  let settled: string;
  let readError: string;
  /** The tokens of the creates, with the endpoint that each made. */
  let made: Map<string, string>;

  beforeEach(() => {
    settled = "ACTIVE";
    readError = "ENDPOINT_NOT_FOUND";
    made = new Map();
    fake = fakeDeploys(
      sdkClient("opensearch", "OpenSearchClient"),
      [OpenSearchVpcEndpoint],
      {
        CreateVpcEndpoint({ ClientToken, DomainArn, VpcOptions }) {
          if (!made.has(ClientToken)) {
            made.set(ClientToken, id);
            live = { DomainArn, VpcOptions };
            states = ["CREATING", "CREATING"];
          }
          failing("CreateVpcEndpoint");
          return { VpcEndpoint: { VpcEndpointId: id, Status: "CREATING" } };
        },
        DescribeVpcEndpoints() {
          const Status = status(settled);
          return live
            ? {
                VpcEndpoints: [
                  {
                    ...live,
                    VpcOptions: { ...live.VpcOptions, VPCId: "vpc-1" },
                    VpcEndpointId: id,
                    Status,
                    Endpoint: "vpc-shop.es.amazonaws.com",
                  },
                ],
                VpcEndpointErrors: [],
              }
            : {
                VpcEndpoints: [],
                VpcEndpointErrors: [
                  { VpcEndpointId: id, ErrorCode: readError },
                ],
              };
        },
        UpdateVpcEndpoint({ VpcOptions }) {
          failing("UpdateVpcEndpoint");
          if (settled === "ACTIVE") live!.VpcOptions = VpcOptions;
          states = ["UPDATING"];
        },
        DeleteVpcEndpoint() {
          failing("DeleteVpcEndpoint");
          states = ["ACTIVE", "DELETING", "GONE"];
        },
      },
    );
  });

  const deploy = (options: Options = VpcOptions, arn = DomainArn) =>
    fake.deploy(() => {
      new OpenSearchVpcEndpoint("access", {
        config: { DomainArn: arn, VpcOptions: options },
      });
    });

  it("creates, updates and deletes an endpoint", async () => {
    await deploy();
    await deploy();
    expect(calls()).toEqual(["CreateVpcEndpoint"]);
    const [record] = await fake.runtime.state.values();
    expect(record!.output).toMatchObject({
      VpcEndpointId: id,
      Endpoint: "vpc-shop.es.amazonaws.com",
    });

    await deploy({ SubnetIds: ["subnet-2"], SecurityGroupIds: ["sg-1"] });
    expect(fake.takeWrites()).toEqual([
      [
        "UpdateVpcEndpoint",
        {
          VpcEndpointId: id,
          VpcOptions: { SubnetIds: ["subnet-2"], SecurityGroupIds: ["sg-1"] },
        },
      ],
    ]);
    await fake.destroy();
    expect(live).toBeUndefined();
    expect(calls()).toEqual(["DeleteVpcEndpoint"]);
  });

  it("repairs the security groups that someone changed", async () => {
    await deploy();
    live!.VpcOptions.SecurityGroupIds = ["sg-open"];
    await deploy();
    expect(live!.VpcOptions.SecurityGroupIds).toEqual(["sg-1"]);
  });

  it("keeps the live security groups that config leaves out", async () => {
    await deploy({ SubnetIds: ["subnet-1"] });
    live!.VpcOptions.SecurityGroupIds = ["sg-default"];
    await deploy({ SubnetIds: ["subnet-2"] });
    expect(live!.VpcOptions).toEqual({
      SubnetIds: ["subnet-2"],
      SecurityGroupIds: ["sg-default"],
    });
  });

  it("makes one endpoint when the answer to the create is lost", async () => {
    failures.CreateVpcEndpoint = [
      awsError("InternalException", "Oops", 500),
      awsError("InternalException", "Oops", 500),
    ];
    await deploy();
    expect(calls()).toHaveLength(3);
    expect(made.size).toBe(1);
  });

  it("doesn't take an endpoint for missing that it can't read", async () => {
    await deploy();
    const endpoint = live;
    live = undefined;
    readError = "SERVER_ERROR";
    calls();
    await expect(deploy()).rejects.toThrow("SERVER_ERROR");
    await expect(fake.destroy()).rejects.toThrow("SERVER_ERROR");
    expect(calls()).toEqual([]);
    live = endpoint;
    readError = "ENDPOINT_NOT_FOUND";
    await fake.destroy();
  });

  it("reports a create, an update and a delete that failed", async () => {
    settled = "CREATE_FAILED";
    await expect(deploy()).rejects.toThrow("couldn't create");
    settled = "ACTIVE";
    await deploy();
    settled = "UPDATE_FAILED";
    await expect(deploy({ ...VpcOptions, SubnetIds: ["bad"] })).rejects.toThrow(
      "couldn't update",
    );
    // The next deploy makes the update again.
    settled = "ACTIVE";
    await deploy({ ...VpcOptions, SubnetIds: ["subnet-3"] });
    expect(live!.VpcOptions.SubnetIds).toEqual(["subnet-3"]);
    settled = "DELETE_FAILED";
    const destroyed = fake.destroy();
    while (!states.includes("GONE")) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    states = [];
    await expect(destroyed).rejects.toThrow("couldn't delete");
  });

  it("refuses another domain, and to remove the security groups", async () => {
    await deploy();
    calls();
    await expect(deploy(VpcOptions, `${DomainArn}2`)).rejects.toThrow();
    await expect(deploy({ SubnetIds: ["subnet-1"] })).rejects.toThrow(
      "how to remove VpcOptions.SecurityGroupIds",
    );
    expect(calls()).toEqual([]);
  });
});

describe("OpenSearchPackageAssociation", () => {
  const base = { DomainName: "shop", PackageID: "F111111111" };
  type Config = typeof base & {
    PackageVersion?: string;
    AssociationConfiguration?: {
      KeyStoreAccessOption: { KeyStoreAccessEnabled: boolean };
    };
  };
  /** The newest version that someone imported. */
  let newest: string;
  let settled: string;

  beforeEach(() => {
    newest = "v1";
    settled = "ACTIVE";
    fake = fakeDeploys(
      sdkClient("opensearch", "OpenSearchClient"),
      [OpenSearchPackageAssociation],
      {
        AssociatePackage(input) {
          failing("AssociatePackage");
          live = { ...live, ...input, PackageVersion: newest };
          states = ["ASSOCIATING", "ASSOCIATING"];
        },
        ListPackagesForDomain({ NextToken }) {
          if (!NextToken) {
            return {
              DomainPackageDetailsList: [{ PackageID: "F222222222" }],
              NextToken: "2",
            };
          }
          const DomainPackageStatus = status(settled);
          return {
            DomainPackageDetailsList: live
              ? [
                  {
                    ...live,
                    DomainPackageStatus,
                    ReferencePath: "analyzers/F111111111",
                    ErrorDetails: settled.endsWith("FAILED")
                      ? { ErrorType: "Bad", ErrorMessage: "It is broken" }
                      : undefined,
                  },
                ]
              : [],
          };
        },
        DissociatePackage() {
          failing("DissociatePackage");
          states = ["ACTIVE", "DISSOCIATING", "GONE"];
        },
      },
    );
  });

  const deploy = (config: Config = base) =>
    fake.deploy(() => {
      new OpenSearchPackageAssociation("words", { config });
    });

  it("adds a package to a domain, and removes it", async () => {
    await deploy();
    newest = "v2";
    await deploy();
    expect(calls()).toEqual(["AssociatePackage"]);
    const [record] = await fake.runtime.state.values();
    expect(record!.output).toMatchObject({
      ReferencePath: "analyzers/F111111111",
    });
    await fake.destroy();
    expect(live).toBeUndefined();
    expect(calls()).toEqual(["DissociatePackage"]);
  });

  it("deploys a new version, but only the one in config", async () => {
    await deploy({ ...base, PackageVersion: "v1" });
    newest = "v2";
    await deploy({ ...base, PackageVersion: "v2" });
    expect(live!.PackageVersion).toBe("v2");
    await expect(deploy({ ...base, PackageVersion: "v3" })).rejects.toThrow(
      "has the version v2",
    );
    calls();
    newest = "v4";
    await deploy();
    expect(calls()).toEqual([]);
    expect(live!.PackageVersion).toBe("v2");
  });

  it("waits while the domain has another change", async () => {
    failures.AssociatePackage = [
      awsError("ConflictException", "Busy", 409),
      awsError("ConflictException", "Busy", 409),
    ];
    await deploy();
    expect(calls()).toHaveLength(3);
  });

  it("never takes over a package that the domain has", async () => {
    live = { ...base, PackageVersion: "v1" };
    await expect(deploy()).rejects.toThrow("Refusing to take over");
    await fake.destroy();
    expect(live).toBeDefined();
    expect(calls()).toEqual([]);
  });

  it("reports a package that AWS couldn't add", async () => {
    settled = "ASSOCIATION_FAILED";
    await expect(deploy()).rejects.toThrow(
      /ASSOCIATION_FAILED.*Bad It is broken.*Dissociate the package/,
    );
    // Someone dissociates it, and the next deploy adds it again.
    live = undefined;
    settled = "ACTIVE";
    await deploy();
    expect(calls()).toEqual(["AssociatePackage", "AssociatePackage"]);
  });

  it("keeps a package that an index needs", async () => {
    await deploy();
    failures.DissociatePackage = [
      awsError("ConflictException", "Used by an index", 409),
    ];
    await expect(fake.destroy()).rejects.toThrow(
      /Used by an index.*Remove it from the settings/,
    );
    expect(live).toBeDefined();
    await fake.destroy();
    expect(live).toBeUndefined();
  });

  it("refuses to remove a setting", async () => {
    const option = { KeyStoreAccessOption: { KeyStoreAccessEnabled: true } };
    await deploy({ ...base, AssociationConfiguration: option });
    calls();
    await expect(deploy()).rejects.toThrow("remove AssociationConfiguration");
    expect(calls()).toEqual([]);
  });
});
