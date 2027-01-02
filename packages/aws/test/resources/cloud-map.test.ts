import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CloudMapHttpNamespace,
  CloudMapInstance,
  CloudMapPrivateDnsNamespace,
  CloudMapPublicDnsNamespace,
  CloudMapService,
} from "src/resources/servicediscovery";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

type Entry = Record<string, any>;

let aws: ReturnType<typeof fakeDeploys>;
let namespaces: Map<string, Entry>;
let services: Map<string, Entry>;
let instances: Map<string, Entry>;
let tags: Map<string, Record<string, string>>;
let operations: Map<string, Entry>;
/** The operation that each create token started. */
let tokens: Map<string, unknown>;
/** Throws in place of the next answers of a call, in order. */
let failures: Record<string, (Error | undefined)[]>;
/** Loses the next answers of a call, after the fake made the change. */
let lost: string[];
/** How often the next operations are still pending when they are read. */
let pending: number;
/** The error of the next operation. */
let operationError: string | undefined;

/** Cloud Map documents two statuses for its errors, so the fake has the other. */
const missing = (code: string) => awsError(code, code, 400);

const find = (map: Map<string, Entry>, id: string, code: string) => {
  const entry = map.get(id);
  if (!entry) throw missing(code);
  return entry;
};
const namespace = (id = "ns-1") => find(namespaces, id, "NamespaceNotFound");
const service = (id = "srv-1") => find(services, id, "ServiceNotFound");
const instance = (input: Entry) =>
  find(instances, `${input.ServiceId}/${input.InstanceId}`, "InstanceNotFound");

const defined = (input: Entry) =>
  Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  );
const tagMap = (list: Entry[] = []) =>
  Object.fromEntries(list.map(({ Key, Value }) => [Key, Value]));

/** Starts an operation that makes its change when it is done. */
function start(apply: () => Entry | void) {
  const Id = `op-${operations.size + 1}`;
  operations.set(Id, { Id, left: pending, error: operationError, apply });
  operationError = undefined;
  return { OperationId: Id };
}

/** Answers a repeated token as Cloud Map does, with the first answer. */
function once(token: string, answer: () => unknown) {
  if (!tokens.has(token)) tokens.set(token, answer());
  return tokens.get(token);
}

const addNamespace = (Type: string, input: Entry) => {
  const Id = `ns-${namespaces.size + 1}`;
  const { Tags, CreatorRequestId, Vpc, Properties, ...rest } = input;
  const SOA = Properties?.DnsProperties.SOA ?? { TTL: 15 };
  namespaces.set(Id, {
    Id,
    Arn: `arn:${Id}`,
    Type,
    ...defined(rest),
    Properties:
      Type === "HTTP"
        ? { HttpProperties: { HttpName: rest.Name } }
        : { DnsProperties: { HostedZoneId: "Z1", SOA } },
  });
  tags.set(`arn:${Id}`, tagMap(Tags));
  return { NAMESPACE: Id };
};

const createNamespace = (Type: string) => (input: Entry) =>
  once(input.CreatorRequestId, () => {
    for (const { Name } of namespaces.values()) {
      if (Name === input.Name) throw awsError("NamespaceAlreadyExists");
    }
    return start(() => addNamespace(Type, input));
  });

// Forgets what a request leaves out, which is the worst that AWS could do.
const updateDnsNamespace = ({ Id, Namespace }: Entry) => {
  const live = namespace(Id);
  return start(() => {
    const { Description, Properties } = Namespace;
    live.Description = Description;
    live.Properties.DnsProperties.SOA = Properties?.DnsProperties.SOA ?? {
      TTL: 15,
    };
  });
};

const answers: Record<string, (input: any) => any> = {
  CreateHttpNamespace: createNamespace("HTTP"),
  CreatePrivateDnsNamespace: createNamespace("DNS_PRIVATE"),
  CreatePublicDnsNamespace: createNamespace("DNS_PUBLIC"),
  GetNamespace: ({ Id }) => ({ Namespace: namespace(Id) }),
  UpdateHttpNamespace({ Id, Namespace }) {
    const live = namespace(Id);
    return start(() => void Object.assign(live, Namespace));
  },
  UpdatePrivateDnsNamespace: updateDnsNamespace,
  UpdatePublicDnsNamespace: updateDnsNamespace,
  DeleteNamespace({ Id }) {
    namespace(Id);
    if ([...services.values()].some((entry) => entry.NamespaceId === Id)) {
      throw awsError("ResourceInUse");
    }
    return start(() => void namespaces.delete(Id));
  },
  GetOperation({ OperationId }) {
    const operation = operations.get(OperationId);
    if (!operation) throw missing("OperationNotFound");
    if (operation.left-- > 0) {
      return { Operation: { Id: OperationId, Status: "PENDING" } };
    }
    if (operation.error) {
      const ErrorMessage = operation.error;
      return {
        Operation: { Status: "FAIL", ErrorCode: "ACCESS_DENIED", ErrorMessage },
      };
    }
    operation.Targets ??= operation.apply() ?? {};
    return { Operation: { Status: "SUCCESS", Targets: operation.Targets } };
  },

  CreateService: ({ Tags, CreatorRequestId, ...input }) =>
    once(CreatorRequestId, () => {
      for (const { Name } of services.values()) {
        if (Name === input.Name) throw awsError("ServiceAlreadyExists");
      }
      const Id = `srv-${services.size + 1}`;
      services.set(Id, {
        Id,
        Arn: `arn:${Id}`,
        attributes: {},
        ...defined(input),
      });
      if (input.DnsConfig) {
        service(Id).DnsConfig = {
          RoutingPolicy: "MULTIVALUE",
          ...input.DnsConfig,
        };
      }
      if (input.HealthCheckConfig) {
        service(Id).HealthCheckConfig = {
          ResourcePath: "/",
          FailureThreshold: 1,
          ...input.HealthCheckConfig,
        };
      }
      tags.set(`arn:${Id}`, tagMap(Tags));
      return { Service: { Id } };
    }),
  GetService({ Id }) {
    const { attributes, ...Service } = service(Id);
    return { Service };
  },
  // Cloud Map removes the records and the health check that a request leaves out.
  UpdateService({ Id, Service }) {
    const live = service(Id);
    return start(() => {
      live.Description = Service.Description;
      live.HealthCheckConfig = Service.HealthCheckConfig;
      live.DnsConfig = Service.DnsConfig && {
        ...live.DnsConfig,
        ...Service.DnsConfig,
      };
    });
  },
  DeleteService({ Id }) {
    service(Id);
    if ([...instances.keys()].some((key) => key.startsWith(`${Id}/`))) {
      throw awsError("ResourceInUse");
    }
    services.delete(Id);
  },
  GetServiceAttributes: ({ ServiceId }) => ({
    ServiceAttributes: { Attributes: service(ServiceId).attributes },
  }),
  UpdateServiceAttributes: ({ ServiceId, Attributes }) =>
    void Object.assign(service(ServiceId).attributes, Attributes),
  DeleteServiceAttributes({ ServiceId, Attributes }) {
    for (const key of Attributes) delete service(ServiceId).attributes[key];
  },

  RegisterInstance: ({ ServiceId, InstanceId, Attributes, CreatorRequestId }) =>
    once(CreatorRequestId ?? `update-${operations.size}`, () =>
      start(() => {
        instances.set(`${ServiceId}/${InstanceId}`, {
          Id: InstanceId,
          Attributes,
        });
      }),
    ),
  GetInstance: (input) => ({ Instance: instance(input) }),
  DeregisterInstance(input) {
    instance(input);
    return start(
      () => void instances.delete(`${input.ServiceId}/${input.InstanceId}`),
    );
  },

  ListTagsForResource: ({ ResourceARN }) => ({
    Tags: Object.entries(tags.get(ResourceARN) ?? {}).map(([Key, Value]) => ({
      Key,
      Value,
    })),
  }),
  TagResource: ({ ResourceARN, Tags }) =>
    void Object.assign(tags.get(ResourceARN)!, tagMap(Tags)),
  UntagResource({ ResourceARN, TagKeys }) {
    for (const key of TagKeys) delete tags.get(ResourceARN)![key];
  },
};

beforeEach(() => {
  [namespaces, services, instances] = [new Map(), new Map(), new Map()];
  [tags, operations, tokens] = [new Map(), new Map(), new Map()];
  failures = {};
  lost = [];
  pending = 0;
  operationError = undefined;
  aws = fakeDeploys(
    sdkClient("servicediscovery", "ServiceDiscoveryClient"),
    [
      CloudMapHttpNamespace,
      CloudMapPrivateDnsNamespace,
      CloudMapPublicDnsNamespace,
      CloudMapService,
      CloudMapInstance,
    ],
    Object.fromEntries(
      Object.entries(answers).map(([call, answer]) => [
        call,
        (input: any) => {
          const failure = failures[call]?.shift();
          if (failure) throw failure;
          const result = answer(input);
          if (lost.includes(call)) {
            lost.splice(lost.indexOf(call), 1);
            throw Object.assign(new Error("timeout"), { name: "TimeoutError" });
          }
          return result;
        },
      ]),
    ),
  );
});

afterEach(() => aws.restore());

const calls = () => aws.takeWrites().map(([call]) => call);

describe("HTTP namespace", () => {
  const deploy = (config: object = {}) =>
    aws.deploy(() => {
      new CloudMapHttpNamespace("shop", {
        config: { Name: "shop", ...config },
      });
    });

  it("waits for its operations, and starts each one once", async () => {
    pending = 3;
    await deploy({ Description: "a", Tags: { a: "1" } });
    expect(calls()).toEqual(["CreateHttpNamespace"]);
    await deploy({ Description: "a", Tags: { a: "1" } });
    expect(calls()).toEqual([]);
    await deploy({ Description: "b", Tags: { b: "1" } });
    expect(calls()).toEqual([
      "UntagResource",
      "TagResource",
      "UpdateHttpNamespace",
    ]);
    expect(namespace().Description).toBe("b");
    await deploy();
    expect(namespace().Description).toBe("");
    expect(tags.get("arn:ns-1")).toEqual({});
    calls();
    await aws.destroy();
    expect(calls()).toEqual(["DeleteNamespace"]);
    expect(namespaces.size).toBe(0);
  });

  it("sends a create again with its token when the answer is lost", async () => {
    lost = ["CreateHttpNamespace", "CreateHttpNamespace"];
    await deploy();
    const writes = aws.takeWrites();
    const sent = writes.map(([, input]) => input.CreatorRequestId);
    expect(sent).toHaveLength(3);
    expect(new Set(sent).size).toBe(1);
    expect(namespaces.size).toBe(1);
  });

  it("keeps the operation of a create while reads of it fail", async () => {
    failures.GetOperation = [
      missing("OperationNotFound"),
      Object.assign(new Error("timeout"), { name: "TimeoutError" }),
    ];
    await deploy();
    expect(calls()).toEqual(["CreateHttpNamespace"]);
    await deploy();
    expect(calls()).toEqual([]);
  });

  it("reports the error of a create, and can then create again", async () => {
    operationError = "No permission for the zone";
    await expect(deploy()).rejects.toThrow(
      "Cloud Map couldn't finish the namespace shop: ACCESS_DENIED: No permission for the zone",
    );
    await deploy();
    expect(namespaces.size).toBe(1);
  });

  it("refuses a name that is taken, and never deletes that namespace", async () => {
    addNamespace("HTTP", { Name: "shop" });
    await expect(deploy()).rejects.toThrow(/already has the namespace shop/);
    await aws.destroy();
    expect(calls()).toEqual(["CreateHttpNamespace"]);
    expect(namespaces.size).toBe(1);
  });

  it("reports the error of an update, and makes it again", async () => {
    await deploy();
    operationError = "no";
    await expect(deploy({ Description: "a" })).rejects.toThrow(
      /couldn't finish the update of the namespace: ACCESS_DENIED: no/,
    );
    await deploy({ Description: "a" });
    expect(namespace().Description).toBe("a");
  });

  it("waits while the same change is still being made", async () => {
    await deploy();
    failures.DeleteNamespace = [awsError("DuplicateRequest")];
    await aws.destroy();
    expect(namespaces.size).toBe(0);
  });

  it("succeeds if the namespace is gone, and refuses one with services", async () => {
    await deploy();
    services.set("srv-1", { NamespaceId: "ns-1" });
    await expect(aws.destroy()).rejects.toThrow(/Delete its services first/);
    services.clear();
    namespaces.clear();
    await aws.destroy();
  });

  it("refuses to be replaced", async () => {
    await deploy();
    calls();
    await expect(deploy({ Name: "other" })).rejects.toThrow();
    expect(calls()).toEqual([]);
  });
});

describe.each([
  ["private", "CreatePrivateDnsNamespace", "UpdatePrivateDnsNamespace"],
  ["public", "CreatePublicDnsNamespace", "UpdatePublicDnsNamespace"],
])("%s DNS namespace", (kind, create, update) => {
  const ttl = (TTL: number) => ({
    Properties: { DnsProperties: { SOA: { TTL } } },
  });
  const deploy = (config: object = {}) =>
    aws.deploy(() => {
      const shared = { Name: "shop.example.com", ...config };
      if (kind === "public") {
        new CloudMapPublicDnsNamespace("shop", { config: shared });
      } else {
        new CloudMapPrivateDnsNamespace("shop", {
          config: { ...shared, Vpc: "vpc-1" },
        });
      }
    });

  it("creates, changes and deletes the namespace", async () => {
    await deploy({ Description: "a", ...ttl(60) });
    await deploy({ Description: "b", ...ttl(30) });
    expect(calls()).toEqual([create, update]);
    expect(namespace()).toMatchObject({ Description: "b", ...ttl(30) });
    await deploy({ Description: "b", ...ttl(30) });
    expect(calls()).toEqual([]);
    await aws.destroy();
    expect(namespaces.size).toBe(0);
  });

  it("keeps a TTL that someone else set", async () => {
    await deploy({ Description: "a" });
    namespace().Properties.DnsProperties.SOA = { TTL: 99 };
    await deploy({ Description: "b" });
    expect(namespace()).toMatchObject({ Description: "b", ...ttl(99) });
  });

  it("keeps a description that someone else wrote, and removes its own", async () => {
    await deploy(ttl(60));
    namespace().Description = "theirs";
    await deploy(ttl(30));
    expect(namespace()).toMatchObject({ Description: "theirs", ...ttl(30) });
    await deploy({ Description: "ours", ...ttl(30) });
    await deploy(ttl(30));
    expect(namespace()).toMatchObject({ Description: "", ...ttl(30) });
  });

  it("refuses to remove the TTL", async () => {
    await deploy(ttl(60));
    await expect(deploy()).rejects.toThrow(/can't reset Properties/);
  });
});

describe("service", () => {
  const A = { Type: "A", TTL: 60 } as const;
  const SRV = { Type: "SRV", TTL: 60 } as const;
  const DnsConfig = { DnsRecords: [A, SRV] };
  const HealthCheckConfig = { Type: "HTTP" };
  const deploy = (config: object = {}) =>
    aws.deploy(() => {
      new CloudMapService("web", {
        config: { Name: "web", NamespaceId: "ns-1", ...config } as any,
      });
    });

  it("creates a service with attributes, and doesn't change it again", async () => {
    const config = {
      Description: "a",
      DnsConfig,
      HealthCheckConfig,
      Attributes: { team: "shop" },
      Tags: { a: "1" },
    };
    await deploy(config);
    expect(calls()).toEqual(["CreateService", "UpdateServiceAttributes"]);
    // The order of the records has no meaning, and AWS adds its defaults.
    service().DnsConfig.DnsRecords.reverse();
    await deploy(config);
    expect(calls()).toEqual([]);
    await aws.destroy();
    expect(services.size).toBe(0);
  });

  it("makes one service when the answer of the create is lost", async () => {
    lost = ["CreateService"];
    await deploy();
    expect(services.size).toBe(1);
  });

  it("keeps the token of a lost create after an error that passes", async () => {
    lost = ["CreateService"];
    failures.CreateService = [undefined, awsError("DuplicateRequest")];
    await deploy();
    const sent = aws.takeWrites().map(([, input]) => input.CreatorRequestId);
    expect(sent).toHaveLength(3);
    expect(new Set(sent).size).toBe(1);
    expect(services.size).toBe(1);
  });

  it("refuses a name that is taken", async () => {
    services.set("srv-9", { Name: "web" });
    await expect(deploy()).rejects.toThrow(/already has the service web/);
    await aws.destroy();
    expect(services.size).toBe(1);
  });

  it("deletes a new service whose attributes Cloud Map refuses", async () => {
    failures.UpdateServiceAttributes = [
      missing("ServiceNotFound"),
      awsError("ServiceAttributesLimitExceededException"),
    ];
    await expect(deploy({ Attributes: { a: "1" } })).rejects.toThrow();
    expect(calls()).toEqual([
      "CreateService",
      "UpdateServiceAttributes",
      "UpdateServiceAttributes",
      "DeleteService",
    ]);
  });

  it("keeps the records and the health check when only the description changes", async () => {
    await deploy({ DnsConfig });
    service().HealthCheckConfig = { Type: "TCP", FailureThreshold: 3 };
    await deploy({ DnsConfig, Description: "b" });
    expect(service()).toMatchObject({
      Description: "b",
      DnsConfig: { RoutingPolicy: "MULTIVALUE", DnsRecords: [A, SRV] },
      HealthCheckConfig: { Type: "TCP", FailureThreshold: 3 },
    });
  });

  it("changes the TTL and keeps the members that the config leaves out", async () => {
    await deploy({ DnsConfig, HealthCheckConfig });
    service().HealthCheckConfig.FailureThreshold = 5;
    service().Description = "theirs";
    await deploy({
      DnsConfig: { DnsRecords: [{ ...A, TTL: 10 }, SRV] },
      HealthCheckConfig,
    });
    expect(service()).toMatchObject({
      Description: "theirs",
      DnsConfig: { DnsRecords: [{ Type: "A", TTL: 10 }, SRV] },
      HealthCheckConfig: { Type: "HTTP", FailureThreshold: 5 },
    });
  });

  it("removes a health check that the config had, and puts one back", async () => {
    await deploy({ DnsConfig, HealthCheckConfig });
    service().HealthCheckConfig = undefined;
    await deploy({ DnsConfig, HealthCheckConfig });
    expect(service().HealthCheckConfig).toMatchObject({ Type: "HTTP" });
    await deploy({ DnsConfig });
    expect(service().HealthCheckConfig).toBeUndefined();
    expect(service().DnsConfig.DnsRecords).toEqual([A, SRV]);
  });

  const Routed = { ...DnsConfig, RoutingPolicy: "MULTIVALUE" };

  it.each([
    [{ DnsConfig: { ...Routed, DnsRecords: [A] } }, /types of the DNS records/],
    [{ DnsConfig }, /keeps the RoutingPolicy/],
    [{}, /delete the DNS records of all instances/],
    [
      { DnsConfig: { ...DnsConfig, RoutingPolicy: "WEIGHTED" } },
      /can't change the RoutingPolicy/,
    ],
    [
      { DnsConfig: Routed, HealthCheckConfig: { Type: "TCP" } },
      /can't change the Type of a health check/,
    ],
    [{ DnsConfig: Routed, HealthCheckConfig, Name: "other" }, /./],
  ])("refuses the change to %j", async (config, message) => {
    await deploy({ DnsConfig: Routed, HealthCheckConfig });
    calls();
    await expect(deploy(config)).rejects.toThrow(message);
    expect(calls()).toEqual([]);
  });

  it("checks the live routing policy when the config starts to set it", async () => {
    await deploy({ DnsConfig });
    calls();
    await expect(
      deploy({ DnsConfig: { ...DnsConfig, RoutingPolicy: "WEIGHTED" } }),
    ).rejects.toThrow(/can't change the RoutingPolicy/);
    expect(calls()).toEqual([]);
  });

  it("manages all attributes, or none of them", async () => {
    await deploy();
    service().attributes = { theirs: "1" };
    await deploy({ Description: "a" });
    expect(service().attributes).toEqual({ theirs: "1" });
    await deploy({ Description: "a", Attributes: { ours: "1" } });
    expect(service().attributes).toEqual({ ours: "1" });
    await deploy({ Description: "a" });
    expect(service().attributes).toEqual({});
  });

  it("refuses to delete a service with instances", async () => {
    await deploy();
    instances.set("srv-1/i", {});
    await expect(aws.destroy()).rejects.toThrow(/Deregister them first/);
  });

  it.each([
    [
      { NamespaceId: "arn:aws:servicediscovery:::namespace/ns-1" },
      /not its ARN/,
    ],
    [
      { HealthCheckConfig, HealthCheckCustomConfig: {} },
      /either HealthCheckConfig or HealthCheckCustomConfig/,
    ],
  ])("refuses the config %j", async (config, message) => {
    await expect(deploy(config)).rejects.toThrow(message);
    expect(calls()).toEqual([]);
  });
});

describe("instance", () => {
  const deploy = (Attributes: Record<string, string> = { a: "1" }) =>
    aws.deploy(() => {
      new CloudMapInstance("web", {
        config: { ServiceId: "srv-1", InstanceId: "i-1", Attributes },
      });
    });
  const live = () => instance({ ServiceId: "srv-1", InstanceId: "i-1" });

  it("registers, updates and deregisters, and waits each time", async () => {
    pending = 2;
    await deploy();
    await deploy();
    await deploy({ a: "2" });
    expect(live().Attributes).toEqual({ a: "2" });
    await aws.destroy();
    expect(calls()).toEqual([
      "RegisterInstance",
      "RegisterInstance",
      "DeregisterInstance",
    ]);
    expect(instances.size).toBe(0);
  });

  it("doesn't overwrite the instance of someone else", async () => {
    instances.set("srv-1/i-1", { Attributes: { theirs: "1" } });
    await expect(deploy()).rejects.toThrow(/already has the instance i-1/);
    await expect(aws.destroy()).resolves.toBeUndefined();
    expect(calls()).toEqual([]);
    expect(live().Attributes).toEqual({ theirs: "1" });
  });

  it("doesn't overwrite an instance that appears while deploy waits", async () => {
    const other = { Id: "i-1", Attributes: { a: "other" } };
    instances.set("srv-1/i-1", other);
    failures.GetInstance = [missing("InstanceNotFound")];
    failures.RegisterInstance = [awsError("DuplicateRequest")];
    await expect(deploy()).rejects.toThrow(/already has the instance i-1/);
    expect(live()).toEqual(other);
  });

  it("finishes a create whose answers were lost", async () => {
    lost = ["RegisterInstance", "GetOperation"];
    await deploy();
    const sent = aws.takeWrites().map(([, input]) => input.CreatorRequestId);
    expect(sent).toHaveLength(2);
    expect(new Set(sent).size).toBe(1);
    await deploy();
    expect(calls()).toEqual([]);
  });

  it("reports the error of a registration", async () => {
    operationError = "no such zone";
    await expect(deploy()).rejects.toThrow(/the instance i-1: .*no such zone/);
    await deploy();
    expect(live().Attributes).toEqual({ a: "1" });
  });

  it("repairs attributes that someone changed", async () => {
    await deploy();
    live().Attributes = { a: "1", extra: "1" };
    await deploy();
    expect(live().Attributes).toEqual({ a: "1" });
  });

  it("ignores what Cloud Map adds, and the health at the registration", async () => {
    const config = {
      AWS_EC2_INSTANCE_ID: "i-1",
      AWS_INIT_HEALTH_STATUS: "UNHEALTHY",
    };
    await deploy(config);
    live().Attributes = {
      AWS_EC2_INSTANCE_ID: "i-1",
      AWS_INSTANCE_IPV4: "10.0.0.1",
    };
    calls();
    await deploy(config);
    expect(calls()).toEqual([]);
  });

  it("deregisters once, even if a read of the operation fails", async () => {
    await deploy();
    calls();
    failures.GetOperation = [missing("OperationNotFound")];
    await aws.destroy();
    expect(calls()).toEqual(["DeregisterInstance"]);
  });

  it("succeeds if the instance or its service is gone", async () => {
    await deploy();
    instances.clear();
    await aws.destroy();
    await deploy();
    failures.DeregisterInstance = [missing("ServiceNotFound")];
    await aws.destroy();
  });
});
