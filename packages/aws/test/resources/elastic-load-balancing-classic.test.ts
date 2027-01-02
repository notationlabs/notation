import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ElasticLoadBalancingBackendServerPolicies as BackendPolicies,
  ElasticLoadBalancingInstanceRegistration as Registration,
  ElasticLoadBalancingListener as Listener,
  ElasticLoadBalancingLoadBalancer as LoadBalancer,
} from "src/resources/elastic-load-balancing";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

type Entry = Record<string, any>;

let aws: ReturnType<typeof fakeDeploys>;
let balancers: Map<string, Entry>;
/** Throws in place of the next answers of a call, in order. */
let failures: Record<string, (Error | undefined)[]>;
/** Loses the next answers of a call, after the fake made the change. */
let lost: Set<string>;
/** How many reads still find an instance that finishes its requests. */
let draining: number;

const http = {
  Protocol: "HTTP",
  LoadBalancerPort: 80,
  InstancePort: 8080,
} as const;
const https = {
  Protocol: "HTTPS",
  LoadBalancerPort: 443,
  InstancePort: 8080,
  SSLCertificateId: "arn:old",
} as const;
const HealthCheck = {
  Target: "HTTP:8080/health",
  Interval: 15,
  Timeout: 5,
  UnhealthyThreshold: 2,
  HealthyThreshold: 3,
};

const get = (name: string) => {
  const found = balancers.get(name);
  if (!found) throw awsError("AccessPointNotFoundException");
  return found;
};
const shop = () => get("shop");
const ports = () =>
  shop().listeners.map((entry: Entry) => entry.Listener.LoadBalancerPort);

/** Adds a load balancer that deploy didn't make. */
const addBalancer = (input: Entry = {}) => {
  balancers.set("shop", {
    listeners: [{ Listener: http, PolicyNames: [] }],
    Subnets: ["subnet-1"],
    AvailabilityZones: ["eu-west-1a"],
    SecurityGroups: ["sg-1"],
    HealthCheck: { ...HealthCheck, Target: "TCP:80" },
    Instances: [],
    backend: {},
    tags: {},
    attributes: {
      CrossZoneLoadBalancing: { Enabled: false },
      AccessLog: { Enabled: false },
      ConnectionDraining: { Enabled: true, Timeout: 300 },
      ConnectionSettings: { IdleTimeout: 60 },
      AdditionalAttributes: [
        { Key: "elb.http.desyncmitigationmode", Value: "defensive" },
      ],
    },
    ...input,
  });
};

const listenerOf = (port: number) =>
  shop().listeners.find((e: Entry) => e.Listener.LoadBalancerPort === port);

const answers: Record<string, (input: any) => unknown> = {
  CreateLoadBalancer({ LoadBalancerName, Listeners, Tags, ...input }) {
    if (balancers.has(LoadBalancerName)) {
      throw awsError("DuplicateAccessPointNameException");
    }
    addBalancer({
      listeners: Listeners.map((Listener: Entry) => ({
        Listener: { InstanceProtocol: "HTTP", ...Listener },
        PolicyNames: [],
      })),
      tags: Object.fromEntries(
        (Tags ?? []).map((t: Entry) => [t.Key, t.Value]),
      ),
      ...Object.fromEntries(
        Object.entries(input).filter(([, value]) => value !== undefined),
      ),
    });
  },
  DescribeLoadBalancers({ LoadBalancerNames: [name] }) {
    const { listeners, backend, tags, attributes, ...live } = get(name);
    return {
      LoadBalancerDescriptions: [
        {
          ...live,
          LoadBalancerName: name,
          DNSName: `${name}.elb.amazonaws.com`,
          ListenerDescriptions: listeners,
          BackendServerDescriptions: Object.entries(backend).map(
            ([InstancePort, PolicyNames]) => ({
              InstancePort: Number(InstancePort),
              PolicyNames,
            }),
          ),
        },
      ],
    };
  },
  DeleteLoadBalancer: (input) => void balancers.delete(input.LoadBalancerName),
  DescribeTags: () => ({
    TagDescriptions: [
      {
        Tags: Object.entries(shop().tags).map(([Key, Value]) => ({
          Key,
          Value,
        })),
      },
    ],
  }),
  AddTags({ Tags }) {
    for (const { Key, Value } of Tags) shop().tags[Key] = Value;
  },
  RemoveTags({ Tags }) {
    for (const { Key } of Tags) delete shop().tags[Key];
  },
  ConfigureHealthCheck: (input) =>
    void (shop().HealthCheck = input.HealthCheck),
  DescribeLoadBalancerAttributes: () => ({
    LoadBalancerAttributes: shop().attributes,
  }),
  // Forgets what a request leaves out, which is the worst that AWS could do.
  ModifyLoadBalancerAttributes: (input) =>
    void (shop().attributes = input.LoadBalancerAttributes),
  ApplySecurityGroupsToLoadBalancer: (input) =>
    void (shop().SecurityGroups = input.SecurityGroups),
  AttachLoadBalancerToSubnets: (input) =>
    void shop().Subnets.push(...input.Subnets),
  DetachLoadBalancerFromSubnets({ Subnets }) {
    shop().Subnets = shop().Subnets.filter(
      (id: string) => !Subnets.includes(id),
    );
  },
  EnableAvailabilityZonesForLoadBalancer: (input) =>
    void shop().AvailabilityZones.push(...input.AvailabilityZones),
  DisableAvailabilityZonesForLoadBalancer({ AvailabilityZones }) {
    shop().AvailabilityZones = shop().AvailabilityZones.filter(
      (zone: string) => !AvailabilityZones.includes(zone),
    );
  },
  CreateLoadBalancerListeners({ Listeners }) {
    for (const Listener of Listeners) {
      // AWS keeps a listener with the same settings, without an error.
      if (listenerOf(Listener.LoadBalancerPort)) continue;
      shop().listeners.push({
        Listener: { InstanceProtocol: "HTTP", ...Listener },
        PolicyNames: [],
      });
    }
  },
  DeleteLoadBalancerListeners({ LoadBalancerPorts }) {
    shop().listeners = shop().listeners.filter(
      (e: Entry) => !LoadBalancerPorts.includes(e.Listener.LoadBalancerPort),
    );
  },
  SetLoadBalancerListenerSSLCertificate({
    LoadBalancerPort,
    SSLCertificateId,
  }) {
    listenerOf(LoadBalancerPort).Listener = {
      ...listenerOf(LoadBalancerPort).Listener,
      SSLCertificateId,
    };
  },
  SetLoadBalancerPoliciesOfListener: (input) =>
    void (listenerOf(input.LoadBalancerPort).PolicyNames = input.PolicyNames),
  SetLoadBalancerPoliciesForBackendServer: (input) =>
    void (shop().backend[input.InstancePort] = input.PolicyNames),
  RegisterInstancesWithLoadBalancer: (input) =>
    void shop().Instances.push(...input.Instances),
  DeregisterInstancesFromLoadBalancer({ Instances: [{ InstanceId }] }) {
    shop().Instances = shop().Instances.filter(
      (entry: Entry) => entry.InstanceId !== InstanceId,
    );
  },
  DescribeInstanceHealth({ Instances: [{ InstanceId }] }) {
    const State = draining-- > 0 ? "InService" : "OutOfService";
    return { InstanceStates: [{ InstanceId, State }] };
  },
};

beforeEach(() => {
  balancers = new Map();
  failures = {};
  lost = new Set();
  draining = 0;
  aws = fakeDeploys(
    sdkClient("elastic-load-balancing", "ElasticLoadBalancingClient"),
    [LoadBalancer, Listener, BackendPolicies, Registration],
    Object.fromEntries(
      Object.entries(answers).map(([call, answer]) => [
        call,
        (input: any) => {
          const failure = failures[call]?.shift();
          if (failure) throw failure;
          const result = answer(input);
          if (lost.delete(call)) {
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

describe("load balancer", () => {
  const deploy = (config: object = {}) =>
    aws.deploy(() => {
      new LoadBalancer("shop", {
        config: {
          LoadBalancerName: "shop",
          Listeners: [http],
          Subnets: ["subnet-1", "subnet-2"],
          SecurityGroups: ["sg-1"],
          ...config,
        } as any,
      });
    });

  it("creates, configures, changes nothing twice, and deletes", async () => {
    const config = {
      HealthCheck,
      LoadBalancerAttributes: { ConnectionSettings: { IdleTimeout: 30 } },
      Tags: { app: "shop" },
    };
    await deploy(config);
    expect(calls()).toEqual([
      "CreateLoadBalancer",
      "ConfigureHealthCheck",
      "ModifyLoadBalancerAttributes",
    ]);
    // The order of subnets has no meaning.
    shop().Subnets.reverse();
    await deploy(config);
    expect(calls()).toEqual([]);
    await aws.destroy();
    expect(balancers.size).toBe(0);
  });

  it("refuses a name that is taken, and never deletes that load balancer", async () => {
    addBalancer();
    await expect(deploy()).rejects.toThrow(/already has the Classic/);
    await aws.destroy().catch(() => {});
    expect(calls()).toEqual([]);
    expect(balancers.size).toBe(1);
  });

  it("doesn't take over the load balancer of a create whose answer was lost", async () => {
    lost.add("CreateLoadBalancer");
    await expect(deploy()).rejects.toThrow(/timeout/);
    await expect(deploy()).rejects.toThrow(/can't confirm/);
    await expect(aws.destroy()).rejects.toThrow(/Cannot confirm/);
    expect(balancers.size).toBe(1);
  });

  it("deletes a new load balancer that AWS refuses to configure", async () => {
    failures.ConfigureHealthCheck = [awsError("InvalidParameterValue")];
    await expect(deploy({ HealthCheck })).rejects.toThrow();
    expect(balancers.size).toBe(0);
  });

  it("configures a new load balancer again after an error that passes", async () => {
    failures.ConfigureHealthCheck = [
      awsError("AccessPointNotFoundException"),
      awsError("ServiceUnavailable", "busy", 503),
    ];
    await deploy({ HealthCheck });
    expect(calls()).toEqual([
      "CreateLoadBalancer",
      "ConfigureHealthCheck",
      "ConfigureHealthCheck",
      "ConfigureHealthCheck",
    ]);
  });

  it("waits for a certificate that was just uploaded", async () => {
    failures.CreateLoadBalancer = [awsError("CertificateNotFoundException")];
    await deploy({ Listeners: [https] });
    expect(calls()).toEqual(["CreateLoadBalancer", "CreateLoadBalancer"]);
  });

  it("changes only its own listeners", async () => {
    await deploy({ Listeners: [http, https] });
    // Another resource has this one.
    shop().listeners.push({
      Listener: { ...http, LoadBalancerPort: 8080 },
      PolicyNames: [],
    });
    calls();
    const renewed = { ...https, SSLCertificateId: "arn:new" };
    const added = { ...http, LoadBalancerPort: 81 };
    await deploy({ Listeners: [renewed, added] });
    expect(aws.takeWrites()).toEqual([
      [
        "SetLoadBalancerListenerSSLCertificate",
        expect.objectContaining({ SSLCertificateId: "arn:new" }),
      ],
      [
        "CreateLoadBalancerListeners",
        expect.objectContaining({ Listeners: [added] }),
      ],
      [
        "DeleteLoadBalancerListeners",
        expect.objectContaining({ LoadBalancerPorts: [80] }),
      ],
    ]);
    expect(ports().sort()).toEqual([443, 8080, 81]);
  });

  it("finishes an interrupted change of the listeners", async () => {
    await deploy({ Listeners: [http] });
    const Listeners = [{ ...http, LoadBalancerPort: 81 }];
    failures.DeleteLoadBalancerListeners = [awsError("AccessDenied")];
    await expect(deploy({ Listeners })).rejects.toThrow();
    expect(ports()).toEqual([80, 81]);
    await deploy({ Listeners });
    expect(ports()).toEqual([81]);
  });

  it("puts back a listener that someone deleted", async () => {
    await deploy({ Listeners: [http, https] });
    shop().listeners.shift();
    await deploy({ Listeners: [http, https] });
    expect(ports().sort()).toEqual([443, 80]);
  });

  it("refuses a change that AWS can only make with a new listener", async () => {
    await deploy({ Listeners: [http] });
    calls();
    await expect(
      deploy({ Listeners: [{ ...http, InstancePort: 9090 }] }),
    ).rejects.toThrow(/can't change InstancePort of the listener on port 80/);
    expect(calls()).toEqual([]);
  });

  it("refuses to adopt another listener on a port that the config adds", async () => {
    await deploy();
    shop().listeners.push({
      Listener: { ...http, LoadBalancerPort: 81, InstancePort: 1 },
      PolicyNames: [],
    });
    calls();
    await expect(
      deploy({ Listeners: [http, { ...http, LoadBalancerPort: 81 }] }),
    ).rejects.toThrow(/InstancePort of the listener on port 81/);
    expect(calls()).toEqual([]);
  });

  it.each([
    ["another certificate", { SSLCertificateId: "arn:new" }],
    ["no certificate", { SSLCertificateId: undefined }],
  ])(
    "refuses to change the certificate of another listener to %s",
    async (_name, change) => {
      await deploy();
      shop().listeners.push({ Listener: https, PolicyNames: [] });
      calls();
      await expect(
        deploy({
          Listeners: [http, { ...https, ...change }],
          SecurityGroups: ["sg-2"],
        }),
      ).rejects.toThrow(/Port 443 already has a listener with another/);
      // Not even the security groups, which deploy changes first.
      expect(calls()).toEqual([]);
      expect(listenerOf(443).Listener).toEqual(https);
    },
  );

  it("takes over a listener with the same certificate, and can then change it", async () => {
    await deploy();
    shop().listeners.push({ Listener: https, PolicyNames: [] });
    await deploy({ Listeners: [http, https] });
    calls();
    const renewed = { ...https, SSLCertificateId: "arn:new" };
    await deploy({ Listeners: [http, renewed] });
    expect(calls()).toEqual(["SetLoadBalancerListenerSSLCertificate"]);
  });

  it("keeps the attributes that someone else set", async () => {
    await deploy({
      LoadBalancerAttributes: { ConnectionSettings: { IdleTimeout: 30 } },
    });
    const AccessLog = { Enabled: true, S3BucketName: "logs", EmitInterval: 5 };
    shop().attributes = { ...shop().attributes, AccessLog };
    calls();
    const wanted = (IdleTimeout: number) => ({
      LoadBalancerAttributes: { ConnectionSettings: { IdleTimeout } },
    });
    await deploy(wanted(30));
    expect(calls()).toEqual([]);
    await deploy(wanted(40));
    expect(shop().attributes).toMatchObject({
      AccessLog,
      ConnectionSettings: { IdleTimeout: 40 },
    });
    await expect(deploy({ LoadBalancerAttributes: {} })).rejects.toThrow(
      /can't reset LoadBalancerAttributes.ConnectionSettings/,
    );
  });

  it("keeps the other additional attributes and members of a group", async () => {
    await deploy();
    await deploy({
      LoadBalancerAttributes: {
        ConnectionDraining: { Enabled: true },
        AdditionalAttributes: [{ Key: "elb.other", Value: "1" }],
      },
    });
    expect(shop().attributes).toMatchObject({
      ConnectionDraining: { Enabled: true, Timeout: 300 },
      AdditionalAttributes: [
        { Key: "elb.other", Value: "1" },
        { Key: "elb.http.desyncmitigationmode", Value: "defensive" },
      ],
    });
  });

  it("attaches new subnets before it detaches old ones", async () => {
    await deploy();
    calls();
    await deploy({ Subnets: ["subnet-2", "subnet-3"] });
    expect(aws.takeWrites()).toEqual([
      [
        "AttachLoadBalancerToSubnets",
        { LoadBalancerName: "shop", Subnets: ["subnet-3"] },
      ],
      [
        "DetachLoadBalancerFromSubnets",
        { LoadBalancerName: "shop", Subnets: ["subnet-1"] },
      ],
    ]);
  });

  it("detaches nothing if AWS refuses the new subnet", async () => {
    await deploy();
    failures.AttachLoadBalancerToSubnets = [
      awsError("InvalidConfigurationRequestException", "same zone.", 409),
    ];
    await expect(deploy({ Subnets: ["subnet-1", "subnet-3"] })).rejects.toThrow(
      /same zone. A load balancer can have only one subnet/,
    );
    expect(shop().Subnets).toEqual(["subnet-1", "subnet-2"]);
  });

  it("enables and disables zones", async () => {
    const zones = (...AvailabilityZones: string[]) =>
      deploy({ Subnets: undefined, AvailabilityZones });
    await zones("a", "b");
    await zones("b", "c");
    expect(shop().AvailabilityZones).toEqual(["b", "c"]);
  });

  it("changes tags, security groups and the health check", async () => {
    await deploy({ Tags: { a: "1", b: "1" }, HealthCheck });
    await deploy({
      Tags: { b: "2" },
      SecurityGroups: ["sg-2"],
      HealthCheck: { ...HealthCheck, Interval: 20 },
    });
    expect(shop()).toMatchObject({
      tags: { b: "2" },
      SecurityGroups: ["sg-2"],
      HealthCheck: { Interval: 20 },
    });
    expect(shop().tags).not.toHaveProperty("a");
  });

  it("refuses to remove a setting that AWS keeps, and to be replaced", async () => {
    await deploy({ HealthCheck });
    calls();
    await expect(deploy()).rejects.toThrow(/can't reset HealthCheck/);
    await expect(
      deploy({ HealthCheck, LoadBalancerName: "other" }),
    ).rejects.toThrow();
    expect(calls()).toEqual([]);
  });

  it("needs subnets or zones, and not both", async () => {
    await expect(deploy({ AvailabilityZones: ["a"] })).rejects.toThrow(
      "Set either Subnets or AvailabilityZones",
    );
  });
});

describe("listener", () => {
  const deploy = (config: object = {}) =>
    aws.deploy(() => {
      new Listener("https", {
        config: { LoadBalancerName: "shop", ...https, ...config } as any,
      });
    });

  beforeEach(() => addBalancer());

  it("creates a listener with policies, updates it, and deletes only it", async () => {
    await deploy({ PolicyNames: ["tls"] });
    expect(calls()).toEqual([
      "CreateLoadBalancerListeners",
      "SetLoadBalancerPoliciesOfListener",
    ]);
    await deploy({ PolicyNames: ["tls"] });
    expect(calls()).toEqual([]);
    await deploy({ PolicyNames: [], SSLCertificateId: "arn:new" });
    expect(listenerOf(443)).toMatchObject({
      Listener: { SSLCertificateId: "arn:new" },
      PolicyNames: [],
    });
    await aws.destroy();
    expect(ports()).toEqual([80]);
  });

  it("refuses a port that has a listener, also one with the same settings", async () => {
    shop().listeners.push({ Listener: https, PolicyNames: [] });
    await expect(deploy()).rejects.toThrow(
      /already has a listener on port 443/,
    );
    await aws.destroy().catch(() => {});
    expect(calls()).toEqual([]);
    expect(ports()).toEqual([80, 443]);
  });

  it("deletes a new listener whose policies AWS refuses", async () => {
    failures.SetLoadBalancerPoliciesOfListener = [
      awsError("InvalidConfigurationRequestException", "no", 409),
    ];
    await expect(deploy({ PolicyNames: ["tls"] })).rejects.toThrow("no");
    expect(ports()).toEqual([80]);
  });

  it("waits for a policy that AWS can't find yet", async () => {
    failures.SetLoadBalancerPoliciesOfListener = [
      awsError("PolicyNotFoundException"),
    ];
    await deploy({ PolicyNames: ["tls"] });
    expect(listenerOf(443).PolicyNames).toEqual(["tls"]);
  });

  it("leaves policies alone that the config doesn't mention", async () => {
    await deploy();
    listenerOf(443).PolicyNames = ["ELBSecurityPolicy-2016-08"];
    await deploy({ SSLCertificateId: "arn:new" });
    expect(listenerOf(443).PolicyNames).toEqual(["ELBSecurityPolicy-2016-08"]);
  });

  it("refuses to stop managing the policies or the certificate", async () => {
    await deploy({ PolicyNames: ["tls"] });
    await expect(deploy()).rejects.toThrow(/Set PolicyNames to \[\]/);
    await expect(
      deploy({ PolicyNames: ["tls"], SSLCertificateId: undefined }),
    ).rejects.toThrow(/needs its certificate/);
  });

  it("fails if the load balancer doesn't exist", async () => {
    balancers.clear();
    await expect(deploy()).rejects.toThrow(/load balancer shop was not found/);
    expect(calls()).toEqual([]);
  });

  it("deletes nothing if the load balancer is gone", async () => {
    await deploy();
    balancers.clear();
    calls();
    await aws.destroy();
    expect(calls()).toEqual([]);
  });
});

describe("policies of a server port", () => {
  const deploy = (...PolicyNames: string[]) =>
    aws.deploy(() => {
      new BackendPolicies("proxy", {
        config: { LoadBalancerName: "shop", InstancePort: 8080, PolicyNames },
      });
    });

  beforeEach(() => addBalancer());

  it("enables, replaces and disables the policies of its port", async () => {
    shop().backend[9090] = ["other"];
    await deploy("a", "b");
    calls();
    shop().backend[8080] = ["b", "a"];
    await deploy("a", "b");
    expect(calls()).toEqual([]);
    await deploy("b");
    expect(shop().backend).toEqual({ 8080: ["b"], 9090: ["other"] });
    await aws.destroy();
    expect(shop().backend).toEqual({ 8080: [], 9090: ["other"] });
  });

  it("refuses to overwrite the policies of someone else", async () => {
    shop().backend[8080] = ["theirs"];
    await expect(deploy("mine")).rejects.toThrow(/already has the policies/);
    await aws.destroy().catch(() => {});
    expect(shop().backend).toEqual({ 8080: ["theirs"] });
  });

  it("enables the policies again if someone disabled them", async () => {
    await deploy("a");
    shop().backend[8080] = [];
    await deploy("a");
    expect(shop().backend).toEqual({ 8080: ["a"] });
  });
});

describe("instance", () => {
  const deploy = () =>
    aws.deploy(() => {
      new Registration("web", {
        config: { LoadBalancerName: "shop", InstanceId: "i-1" },
      });
    });

  beforeEach(() => addBalancer());

  it("registers, and waits for the requests before the delete is done", async () => {
    shop().Instances.push({ InstanceId: "i-2" });
    await deploy();
    await deploy();
    expect(calls()).toEqual(["RegisterInstancesWithLoadBalancer"]);
    draining = 6;
    await aws.destroy();
    expect(calls()).toEqual(["DeregisterInstancesFromLoadBalancer"]);
    expect(draining).toBeLessThan(0);
    expect(shop().Instances).toEqual([{ InstanceId: "i-2" }]);
  });

  it("refuses an instance that is registered already", async () => {
    shop().Instances.push({ InstanceId: "i-1" });
    await expect(deploy()).rejects.toThrow(/already registered with shop/);
    await aws.destroy().catch(() => {});
    expect(calls()).toEqual([]);
  });

  it("deregisters once, even if a read fails in between", async () => {
    await deploy();
    calls();
    failures.DescribeInstanceHealth = [
      awsError("ServiceUnavailable", "busy", 503),
    ];
    await expect(aws.destroy()).rejects.toThrow("busy");
    draining = 2;
    await aws.destroy();
    expect(draining).toBeLessThan(0);
    expect(calls()).toEqual(["DeregisterInstancesFromLoadBalancer"]);
  });

  it("takes a terminated instance for deregistered", async () => {
    await deploy();
    calls();
    failures.DescribeInstanceHealth = [awsError("InvalidEndPointException")];
    await aws.destroy();
    await deploy();
    shop().Instances = [];
    calls();
    await aws.destroy();
    expect(calls()).toEqual([]);
  });
});
