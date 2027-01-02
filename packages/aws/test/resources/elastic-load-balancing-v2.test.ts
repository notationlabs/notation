import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AwsError,
  AwsNetworkError,
} from "@notation/blueprints-aws-elastic-load-balancing-v2";
import {
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type BaseResource,
  type ResourceOperationContext,
} from "@notation/resource";
import { sources } from "@notation/std/resources";
import { EC2SecurityGroup, EC2Subnet } from "src/resources/ec2";
import {
  ElasticLoadBalancingV2Listener as Listener,
  ElasticLoadBalancingV2ListenerCertificate as ListenerCertificate,
  ElasticLoadBalancingV2ListenerRule as ListenerRule,
  ElasticLoadBalancingV2LoadBalancer as LoadBalancer,
  ElasticLoadBalancingV2TargetGroup as TargetGroup,
} from "src/resources/elastic-load-balancing-v2";
import { elasticLoadBalancingV2Client } from "src/resources/elastic-load-balancing-v2/client";

const LB = { LoadBalancerArn: "arn:lb" };
const LISTENER = { ListenerArn: "arn:listener" };
const RULE = { RuleArn: "arn:rule" };
const GROUP = { TargetGroupArn: "arn:group" };

function answer(method: string, run: (input: any) => unknown = () => {}) {
  return vi
    .spyOn(elasticLoadBalancingV2Client() as any, method)
    .mockImplementation(async (input) => run(input) ?? {});
}

type Kind = "already exists" | "not found" | "refused" | "invalid input";
const fail =
  (code: string, kind?: Kind, message = code) =>
  (): never => {
    throw new AwsError({
      service: "elastic-load-balancing-v2",
      call: "AnyCall",
      message,
      code,
      status: 400,
      matched: kind && { kind, code, status: 400 },
    });
  };
const missing = fail("NotFound", "not found");

afterEach(() => {
  vi.restoreAllMocks();
});

const read = (resource: BaseResource, key: object, params: object) =>
  resource.read!(key, undefined, params as never) as Promise<any>;
const update = (
  resource: BaseResource,
  key: object,
  patch: object,
  params: object,
  context?: ResourceOperationContext,
) => resource.update!(key, patch, params as never, {}, context);
const reject = (
  resource: BaseResource,
  previous: object,
  desired: object | undefined,
  replace = false,
) =>
  resource.rejectChange!(
    previous as never,
    desired as never,
    {
      replace,
    } as never,
  );

const secret = (id: string) =>
  new sources.Env(id, { config: { key: "ANY", version: "1" } }).credentials
    .value;

const balancerConfig = { LoadBalancerName: "shop", Subnets: ["subnet-1"] };
const balancer = new LoadBalancer("lb", { config: balancerConfig });
const liveBalancer = (settings: object = {}) =>
  answer("describeLoadBalancers", ({ Names }) =>
    Names
      ? missing()
      : {
          LoadBalancers: [
            {
              ...LB,
              LoadBalancerName: "shop",
              Type: "application",
              IpAddressType: "ipv4",
              State: { Code: "active" },
              AvailabilityZones: [{ SubnetId: "subnet-1" }],
              ...settings,
            },
          ],
        },
  );
const liveAttributes = (method: string, attributes: Record<string, string>) =>
  answer(method, () => ({
    Attributes: Object.entries(attributes).map(([Key, Value]) => ({
      Key,
      Value,
    })),
  }));

describe("ElasticLoadBalancingV2LoadBalancer", () => {
  it("names the EC2 classes that it blocks", () => {
    expect(LoadBalancer.blocksDeleteOf).toEqual([
      EC2Subnet.type,
      EC2SecurityGroup.type,
    ]);
  });

  it("needs one of the two forms of its subnets", async () => {
    const declare = (config: object) =>
      new LoadBalancer("bad", { config: config as never }).getParams();
    await expect(declare({ LoadBalancerName: "shop" })).rejects.toThrow(
      "Set either Subnets or SubnetMappings",
    );
    await expect(
      declare({ ...balancerConfig, SubnetMappings: [{ SubnetId: "s" }] }),
    ).rejects.toThrow("Set either Subnets or SubnetMappings");
    await expect(
      declare({
        ...balancerConfig,
        EnforceSecurityGroupInboundRulesOnPrivateLinkTraffic: "off",
      }),
    ).rejects.toThrow("needs SecurityGroups");
  });

  it("refuses a name that is taken, and a wrong answer", async () => {
    const create = answer("createLoadBalancer");
    answer("describeLoadBalancers", () => ({ LoadBalancers: [LB] }));
    await expect(balancer.create(balancerConfig)).rejects.toThrow(
      "already has the load balancer shop",
    );
    expect(create).not.toHaveBeenCalled();

    liveBalancer();
    create.mockImplementation(async () => ({ LoadBalancers: [] }));
    await expect(balancer.create(balancerConfig)).rejects.toThrow(
      "instead of one ARN",
    );
    create.mockImplementation(fail("Duplicate", "already exists"));
    await expect(balancer.create(balancerConfig)).rejects.toThrow(
      "already has the load balancer shop",
    );
  });

  const protectedConfig = {
    ...balancerConfig,
    Attributes: {
      "deletion_protection.enabled": "true",
      "idle_timeout.timeout_seconds": "0",
    },
  };
  const createNew = () =>
    answer("createLoadBalancer", () => ({ LoadBalancers: [LB] }));

  it("deletes a new load balancer whose attributes AWS refuses", async () => {
    createNew();
    liveBalancer();
    const modify = answer(
      "modifyLoadBalancerAttributes",
      fail("ValidationError"),
    );
    const remove = answer("deleteLoadBalancer");
    await expect(balancer.create(protectedConfig)).rejects.toThrow(
      "ValidationError",
    );
    expect(remove).toHaveBeenCalledWith(LB);
    expect(
      (modify.mock.calls[0]![0] as any).Attributes.map(
        (entry: any) => entry.Key,
      ),
    ).toEqual(["idle_timeout.timeout_seconds", "deletion_protection.enabled"]);

    remove.mockImplementation(fail("Throttled"));
    await expect(balancer.create(protectedConfig)).rejects.toThrow(
      /AWS created arn:lb, .* delete it yourself/,
    );
  });

  it("tries the attributes again once the load balancer is active", async () => {
    const create = createNew();
    liveBalancer({ State: { Code: "provisioning" } });
    const modify = answer(
      "modifyLoadBalancerAttributes",
      fail("ValidationError"),
    );
    const remove = answer("deleteLoadBalancer");
    const error = await balancer.create(protectedConfig).catch((e: any) => e);
    expect(error).toBeInstanceOf(ResourceOperationPendingError);

    modify.mockImplementation(async () => ({}));
    await expect(
      balancer.create(protectedConfig, error.callbackContext),
    ).resolves.toEqual(LB);
    expect(create).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
  });

  it("waits until it is active, and reports only what config sets", async () => {
    answer("describeTags");
    liveAttributes("describeLoadBalancerAttributes", {
      "idle_timeout.timeout_seconds": "60",
      "routing.http2.enabled": "true",
    });
    liveBalancer({ State: { Code: "provisioning" } });
    await expect(read(balancer, LB, balancerConfig)).rejects.toBeInstanceOf(
      ResourceOperationPendingError,
    );
    liveBalancer({ State: { Code: "failed" } });
    await expect(read(balancer, LB, balancerConfig)).rejects.toThrow("failed");

    liveBalancer({
      SecurityGroups: ["sg-2", "sg-1"],
      AvailabilityZones: [{ SubnetId: "subnet-2" }, { SubnetId: "subnet-1" }],
    });
    const config = {
      ...balancerConfig,
      Subnets: ["subnet-1", "subnet-2"],
      SecurityGroups: ["sg-1", "sg-2"],
      Attributes: { "idle_timeout.timeout_seconds": "120" },
    };
    const found = await read(balancer, LB, config);
    expect(found).toMatchObject({
      Subnets: config.Subnets,
      SecurityGroups: config.SecurityGroups,
      Attributes: { "idle_timeout.timeout_seconds": "60" },
      EnablePrefixForIpv6SourceNat: "off",
    });
    const IpamPools = { Ipv4IpamPoolId: "ipam-pool-1" };
    expect(
      await read(balancer, LB, { ...balancerConfig, IpamPools }),
    ).toHaveProperty("IpamPools", {});
    const SubnetMappings = [
      { SubnetId: "subnet-1", AllocationId: "eipalloc-1" },
    ];
    expect(
      await read(balancer, LB, { LoadBalancerName: "shop", SubnetMappings }),
    ).toMatchObject({
      SubnetMappings: [{ SubnetId: "subnet-2" }, { SubnetId: "subnet-1" }],
    });
  });

  it("changes the subnets and the address type of an Application Load Balancer apart", async () => {
    liveBalancer();
    const subnets = answer("setSubnets", () => ({ IpAddressType: "ipv4" }));
    const type = answer("setIpAddressType");
    const moved = { Subnets: ["subnet-1", "subnet-2"] };
    await update(balancer, LB, moved, { ...balancerConfig, ...moved });
    expect(subnets).toHaveBeenCalledWith({ ...LB, ...moved });
    expect(type).not.toHaveBeenCalled();

    const both = { ...moved, IpAddressType: "dualstack" };
    await update(balancer, LB, both, { ...balancerConfig, ...both });
    expect(type).toHaveBeenCalledWith({ ...LB, IpAddressType: "dualstack" });
  });

  it("keeps the settings that a call might reset", async () => {
    liveBalancer({
      Type: "network",
      IpAddressType: "dualstack",
      EnablePrefixForIpv6SourceNat: "on",
      SecurityGroups: ["sg-1"],
      EnforceSecurityGroupInboundRulesOnPrivateLinkTraffic: "off",
    });
    const subnets = answer("setSubnets");
    const groups = answer("setSecurityGroups");
    const pools = answer("modifyIpPools");
    const patch = {
      Subnets: ["subnet-1", "subnet-2"],
      SecurityGroups: ["sg-2"],
      IpamPools: undefined,
    };
    await update(balancer, LB, patch, { ...balancerConfig, ...patch });
    expect(subnets).toHaveBeenCalledWith({
      ...LB,
      Subnets: patch.Subnets,
      IpAddressType: "dualstack",
      EnablePrefixForIpv6SourceNat: "off",
    });
    expect(groups).toHaveBeenCalledWith({
      ...LB,
      SecurityGroups: ["sg-2"],
      EnforceSecurityGroupInboundRulesOnPrivateLinkTraffic: "off",
    });
    expect(pools).toHaveBeenCalledWith({ ...LB, RemoveIpamPools: ["ipv4"] });
  });

  it("sends at most 20 attributes at a time, and only changed ones", async () => {
    const Attributes = Object.fromEntries(
      Array.from({ length: 25 }, (_, i) => [`key.${i}`, "new"]),
    );
    liveBalancer();
    liveAttributes("describeLoadBalancerAttributes", { "key.0": "new" });
    const modify = answer("modifyLoadBalancerAttributes");
    await update(
      balancer,
      LB,
      { Attributes },
      { ...balancerConfig, Attributes },
    );
    expect(
      modify.mock.calls.map(([input]: any) => input.Attributes.length),
    ).toEqual([20, 4]);
  });

  it("refuses what AWS can't do, or would do by surprise", async () => {
    const on = { "deletion_protection.enabled": "true" };
    const previous = { ...balancerConfig, Attributes: on };
    expect(reject(balancer, previous, undefined)).toContain(
      "has deletion protection",
    );
    expect(reject(balancer, balancerConfig, undefined)).toBeUndefined();
    expect(reject(balancer, previous, balancerConfig)).toContain(
      "AWS keeps the attribute deletion_protection.enabled",
    );
    expect(
      reject(
        balancer,
        { ...balancerConfig, SecurityGroups: ["sg-1"] },
        balancerConfig,
      ),
    ).toContain("AWS keeps SecurityGroups");
    expect(
      reject(
        balancer,
        { ...balancerConfig, Type: "network" },
        { ...balancerConfig, Type: "network", SecurityGroups: ["sg-1"] },
      ),
    ).toContain("created without one");
    const moved = { ...balancerConfig, Subnets: ["subnet-2"] };
    expect(reject(balancer, balancerConfig, moved)).toBeUndefined();
    expect(
      reject(
        balancer,
        { ...balancerConfig, Type: "gateway" },
        { ...moved, Type: "gateway" },
      ),
    ).toContain("can't remove the subnet subnet-1");

    liveBalancer({ Type: "gateway" });
    const subnets = answer("setSubnets");
    await expect(
      update(balancer, LB, { Subnets: ["subnet-2"] }, moved),
    ).rejects.toThrow("can't remove the subnet subnet-1");
    expect(subnets).not.toHaveBeenCalled();
  });

  it("deletes once, waits, and explains a refusal", async () => {
    liveBalancer();
    const remove = answer("deleteLoadBalancer");
    const modify = answer("modifyLoadBalancerAttributes");
    const error = await balancer.delete(LB, {} as never).catch((e: any) => e);
    expect(error).toBeInstanceOf(ResourceOperationPendingError);
    answer("describeLoadBalancers", missing);
    await balancer.delete(LB, {} as never, error.callbackContext);
    expect(remove).toHaveBeenCalledTimes(1);

    remove.mockImplementation(fail("OperationNotPermitted", "refused"));
    const refused = await balancer.delete(LB, {} as never).catch((e: any) => e);
    expect(refused).toBeInstanceOf(ResourceDeletionRefusedError);
    expect(refused.message).toContain("deletion_protection.enabled");
    expect(modify).not.toHaveBeenCalled();
  });
});

const groupConfig = { TargetGroupName: "shop" };
const group = new TargetGroup("group", { config: groupConfig });

describe("ElasticLoadBalancingV2TargetGroup", () => {
  it("deletes a new target group whose attributes AWS refuses", async () => {
    answer("describeTargetGroups", missing);
    answer("createTargetGroup", () => ({ TargetGroups: [GROUP] }));
    const modify = answer(
      "modifyTargetGroupAttributes",
      fail("ValidationError"),
    );
    const remove = answer("deleteTargetGroup");
    const params = {
      ...groupConfig,
      Attributes: { "stickiness.enabled": "x" },
    };
    await expect(group.create(params)).rejects.toThrow("ValidationError");
    expect(remove).toHaveBeenCalledWith(GROUP);

    // An answer that is lost isn't a refusal.
    remove.mockClear();
    modify.mockImplementation(() => {
      throw new AwsNetworkError({
        service: "elastic-load-balancing-v2",
        call: "ModifyTargetGroupAttributes",
        message: "socket hang up",
      });
    });
    const error = await group.create(params).catch((e: any) => e);
    expect(error).toBeInstanceOf(ResourceOperationPendingError);
    expect(error.callbackContext).toMatchObject({ arn: "arn:group" });
    expect(remove).not.toHaveBeenCalled();
  });

  it("changes only the attributes that differ", async () => {
    liveAttributes("describeTargetGroupAttributes", {
      "stickiness.enabled": "true",
      "deregistration_delay.timeout_seconds": "300",
    });
    const modify = answer("modifyTargetGroupAttributes");
    const Attributes = {
      "stickiness.enabled": "true",
      "deregistration_delay.timeout_seconds": "30",
    };
    await update(group, GROUP, { Attributes }, { ...groupConfig, Attributes });
    expect(modify).toHaveBeenCalledWith({
      ...GROUP,
      Attributes: [
        { Key: "deregistration_delay.timeout_seconds", Value: "30" },
      ],
    });
    expect(
      reject(group, { ...groupConfig, Attributes }, groupConfig),
    ).toContain("AWS keeps the attribute stickiness.enabled");
  });

  it("refuses to reset a health check setting, or to replace the group", () => {
    const previous = { ...groupConfig, HealthCheckPath: "/health" };
    expect(reject(group, previous, groupConfig)).toContain(
      "can't reset HealthCheckPath",
    );
    expect(reject(group, previous, previous, true)).toContain(
      "would delete its target registrations",
    );
  });
});

const OIDC = {
  Issuer: "https://id.example.org",
  AuthorizationEndpoint: "https://id.example.org/a",
  TokenEndpoint: "https://id.example.org/t",
  UserInfoEndpoint: "https://id.example.org/u",
  ClientId: "shop",
};
const signIn = {
  Type: "authenticate-oidc" as const,
  AuthenticateOidcConfig: OIDC,
};
const forward = { Type: "forward" as const, ...GROUP };
const listenerConfig = {
  ...LB,
  Protocol: "HTTPS" as const,
  Port: 443,
  DefaultActions: [forward],
};
const listener = new Listener("listener", { config: listenerConfig });

describe("the secrets of a listener and a rule", () => {
  const ruleConfig = {
    ...LISTENER,
    Priority: 1,
    Conditions: [],
    Actions: [forward],
  };
  const declare = (config: object) =>
    new Listener("bad", {
      config: { ...listenerConfig, ...config } as never,
    });
  const params = (config: object) => declare(config).planParams();
  const rule = (config: object) =>
    new ListenerRule("bad", {
      config: { ...ruleConfig, ...config } as never,
    }).planParams();

  it("refuses plain text without repeating it", async () => {
    const DefaultActions = [signIn, forward];
    for (const attempt of [
      params({ DefaultActions, OidcClientSecret: "hunter2" }),
      rule({ Actions: DefaultActions, OidcClientSecret: "hunter2" }),
      rule({ SecretHeaders: { "X-Shop": "hunter2" } }),
    ]) {
      const error = await attempt.catch((e: any) => e);
      expect(error.message).toContain("must be a credential");
      expect(error.message).not.toContain("hunter2");
    }
    for (const member of [
      { ClientSecret: "hunter2" },
      { UseExistingClientSecret: true },
    ]) {
      const error = await (async () =>
        params({
          DefaultActions: [
            { ...signIn, AuthenticateOidcConfig: { ...OIDC, ...member } },
          ],
        }))().catch((e: any) => e);
      expect(error.message).toContain("OidcClientSecret");
      expect(error.message).not.toContain("hunter2");
    }
  });

  it("needs the client secret exactly when an action signs users in", async () => {
    await expect(params({ DefaultActions: [signIn, forward] })).rejects.toThrow(
      "needs the client secret",
    );
    await expect(
      params({ OidcClientSecret: secret("unused") }),
    ).rejects.toThrow("only for an action");
    await expect(
      params({
        DefaultActions: [signIn, forward],
        OidcClientSecret: secret("used"),
      }),
    ).resolves.toMatchObject({ OidcClientSecret: { $unknown: "after-apply" } });
  });

  it("sends a header that can hold a secret to SecretHeaders", async () => {
    const header = (HttpHeaderName: string) => ({
      Conditions: [
        {
          Field: "http-header",
          HttpHeaderConfig: { HttpHeaderName, Values: ["hunter2"] },
        },
      ],
    });
    for (const name of ["Authorization", "X-Custom-Header", "X-Api-Key"]) {
      const error = await rule(header(name)).catch((e: any) => e);
      expect(error.message).toContain("SecretHeaders");
      expect(error.message).not.toContain("hunter2");
    }
    await expect(rule(header("User-Agent"))).resolves.toBeDefined();
    await expect(
      rule({
        ...header("X-Shop"),
        SecretHeaders: { "x-shop": secret("shop") },
      }),
    ).rejects.toThrow("both Conditions and SecretHeaders");
    await expect(rule({})).rejects.toThrow("at least one condition");
  });
});

describe("ElasticLoadBalancingV2Listener", () => {
  const live = (settings: object = {}) => {
    answer("describeTags");
    return answer("describeListeners", () => ({
      Listeners: [{ ...LISTENER, ...listenerConfig, ...settings }],
    }));
  };

  it("takes AWS's defaults for no change, and other values for one", async () => {
    const config = {
      ...listenerConfig,
      DefaultActions: [
        signIn,
        {
          Type: "redirect" as const,
          RedirectConfig: {
            Protocol: "HTTPS",
            StatusCode: "HTTP_301" as const,
          },
        },
      ],
      OidcClientSecret: "marker",
      MutualAuthentication: { Mode: "verify", TrustStoreArn: "arn:store" },
    };
    const oidc = {
      ...OIDC,
      SessionCookieName: "AWSELBAuthSessionCookie",
      SessionTimeout: 604800,
      Scope: "openid",
      OnUnauthenticatedRequest: "authenticate",
    };
    const described = (Host: string) => ({
      DefaultActions: [
        {
          Type: "redirect",
          Order: 2,
          RedirectConfig: {
            Protocol: "HTTPS",
            Port: "#{port}",
            Host,
            Path: "/#{path}",
            Query: "#{query}",
            StatusCode: "HTTP_301",
          },
        },
        {
          Type: "authenticate-oidc",
          Order: 1,
          AuthenticateOidcConfig: { ...oidc, ClientSecret: "hunter2" },
        },
      ],
      MutualAuthentication: {
        ...config.MutualAuthentication,
        IgnoreClientCertificateExpiry: false,
        TrustStoreAssociationStatus: "active",
      },
    });
    live(described("#{host}"));
    expect(await read(listener, LISTENER, config)).toMatchObject({
      DefaultActions: config.DefaultActions,
      OidcClientSecret: "marker",
      MutualAuthentication: config.MutualAuthentication,
    });

    live(described("example.org"));
    const other = await read(listener, LISTENER, config);
    expect(other.DefaultActions[0].RedirectConfig.Host).toBe("example.org");
    expect(JSON.stringify(other)).not.toContain("hunter2");

    live();
    expect(await read(listener, LISTENER, config)).toMatchObject({
      OidcClientSecret: "",
      MutualAuthentication: expect.not.objectContaining({ Mode: "verify" }),
    });
  });

  it("sees another target group or weight", async () => {
    const groups = (...weights: number[]) => ({
      Type: "forward" as const,
      ForwardConfig: {
        TargetGroups: weights.map((Weight, i) => ({
          TargetGroupArn: `arn:${i}`,
          Weight,
        })),
      },
    });
    const config = { ...listenerConfig, DefaultActions: [groups(1, 1)] };
    const reversed = groups(1, 1);
    reversed.ForwardConfig.TargetGroups.reverse();
    live({ DefaultActions: [reversed] });
    expect((await read(listener, LISTENER, config)).DefaultActions).toBe(
      config.DefaultActions,
    );
    live({ DefaultActions: [groups(1, 2)] });
    expect((await read(listener, LISTENER, config)).DefaultActions).toEqual([
      groups(1, 2),
    ]);
  });

  it("refuses a port that is taken, and any listener without a port", async () => {
    const create = answer("createListener", () => ({ Listeners: [LISTENER] }));
    live({ Port: 80 });
    await expect(listener.create(listenerConfig)).resolves.toEqual(LISTENER);
    answer("describeListeners", () => ({ Listeners: [LISTENER, LISTENER] }));
    await expect(
      listener.create({ ...listenerConfig, Port: undefined } as never),
    ).rejects.toThrow("Refusing to take over an existing");
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("sends every configured attribute, and no action that didn't change", async () => {
    liveAttributes("describeListenerAttributes", {
      "tcp.idle_timeout.seconds": "350",
      "a.b": "1",
    });
    const attributes = answer("modifyListenerAttributes");
    const modify = answer("modifyListener");
    const Attributes = { "tcp.idle_timeout.seconds": "60", "a.b": "1" };
    await update(
      listener,
      LISTENER,
      { Attributes, SslPolicy: "new" },
      { ...listenerConfig, SslPolicy: "new", Attributes },
    );
    expect((attributes.mock.calls[0]![0] as any).Attributes).toHaveLength(2);
    expect(modify.mock.calls[0]![0]).toMatchObject({
      SslPolicy: "new",
      DefaultActions: undefined,
    });
  });

  it("refuses changes that AWS would ignore or can't make", () => {
    const quic = { ...listenerConfig, Protocol: "QUIC" };
    expect(reject(listener, quic, { ...quic, Port: 444 })).toContain(
      "can't change the port",
    );
    expect(
      reject(listener, { ...listenerConfig, SslPolicy: "p" }, listenerConfig),
    ).toContain("AWS keeps SslPolicy");
  });
});

describe("ElasticLoadBalancingV2ListenerRule", () => {
  const path = (...Values: string[]) => ({
    Field: "path-pattern" as const,
    PathPatternConfig: { Values },
  });
  const header = (HttpHeaderName: string, ...Values: string[]) => ({
    Field: "http-header" as const,
    HttpHeaderConfig: { HttpHeaderName, Values },
  });
  const config = {
    ...LISTENER,
    Priority: 10,
    Conditions: [path("/a", "/b")],
    Actions: [forward],
  };
  const rule = new ListenerRule("rule", { config });
  const live = (settings: object = {}) => {
    answer("describeTags");
    return answer("describeRules", () => ({
      Rules: [{ ...RULE, ...config, Priority: "10", ...settings }],
    }));
  };

  it("compares conditions in any order, with the older form of AWS", async () => {
    const desired = { ...config, SecretHeaders: { "X-Shop": "marker" } };
    live({
      Conditions: [
        header("x-shop", "hunter2"),
        { ...path("/b", "/a"), Values: ["/b", "/a"] },
      ],
    });
    expect(await read(rule, RULE, desired)).toMatchObject({
      Conditions: config.Conditions,
      SecretHeaders: desired.SecretHeaders,
      Priority: 10,
      Transforms: [],
    });
  });

  it("never returns a header or query value that config doesn't have", async () => {
    const desired = { ...config, SecretHeaders: { "X-Shop": "marker" } };
    live({
      Conditions: [
        header("X-Shop", "hunter2", "hunter3"),
        header("X-Other", "hunter4"),
        {
          Field: "query-string",
          QueryStringConfig: { Values: [{ Key: "token", Value: "hunter5" }] },
        },
      ],
    });
    const found = await read(rule, RULE, desired);
    expect(found.SecretHeaders).toEqual({});
    expect(found.Conditions).toHaveLength(2);
    expect(JSON.stringify(found)).not.toContain("hunter");
  });

  it("sends the live value of a secret header that didn't change", async () => {
    const params = {
      ...config,
      Conditions: [path("/c")],
      SecretHeaders: { "X-Shop": undefined, "X-New": "new" },
    };
    live({ Conditions: [header("X-Shop", "hunter2")] });
    const modify = answer("modifyRule");
    const patch = { Conditions: params.Conditions };
    await update(rule, RULE, patch, params);
    expect(modify.mock.calls[0]![0]).toMatchObject({
      Conditions: [
        path("/c"),
        header("X-Shop", "hunter2"),
        header("X-New", "new"),
      ],
      Actions: undefined,
    });

    live({ Conditions: [header("X-Shop", "hunter2", "hunter3")] });
    const error = await update(rule, RULE, patch, params).catch((e: any) => e);
    expect(error.message).toContain("Deploy a new secret for it");
    expect(error.message).not.toContain("hunter");
    expect(modify).toHaveBeenCalledTimes(1);
  });

  it("refuses a secret that AWS would take as a pattern", async () => {
    const create = answer("createRule");
    const error = await rule
      .create({ ...config, SecretHeaders: { "X-Shop": "hunter*" } })
      .catch((e: any) => e);
    expect(error.message).toContain("wildcard");
    expect(error.message).not.toContain("hunter");
    expect(create).not.toHaveBeenCalled();
  });

  it("waits for a priority for a while, but never takes over its rule", async () => {
    const conflict = fail("PriorityInUse", "already exists");
    answer("createRule", conflict);
    answer("setRulePriorities", conflict);
    const modify = answer("modifyRule");
    const waited = { waits: 5 };
    const change = { Priority: 20, Conditions: [path("/c")] };
    const params = { ...config, ...change };
    for (const attempt of [
      (context?: ResourceOperationContext) => rule.create(config, context),
      (context?: ResourceOperationContext) =>
        update(rule, RULE, change, params, context),
    ]) {
      await expect(attempt()).rejects.toBeInstanceOf(
        ResourceOperationPendingError,
      );
      const error = await attempt(waited).catch((e: any) => e);
      expect(error.constructor).toBe(Error);
      expect(error.message).toContain("To swap two rules");
    }
    expect(modify).not.toHaveBeenCalled();
  });

  it("removes every transform with a reset", async () => {
    const modify = answer("modifyRule");
    await update(rule, RULE, { Transforms: [] }, config);
    expect(modify.mock.calls[0]![0]).toMatchObject({ ResetTransforms: true });
    expect(modify.mock.calls[0]![0]).not.toHaveProperty("Transforms");
  });

  it("succeeds when the rule is already gone", async () => {
    answer("deleteRule", missing);
    await expect(rule.delete(RULE, {} as never)).resolves.toBeUndefined();
  });
});

describe("ElasticLoadBalancingV2ListenerCertificate", () => {
  const key = { ...LISTENER, CertificateArn: "arn:cert" };
  const certificate = new ListenerCertificate("extra", { config: key });
  const pages = (...defaults: boolean[]) =>
    answer("describeListenerCertificates", ({ Marker }) => {
      const page = Number(Marker ?? 0);
      return {
        Certificates: [
          { CertificateArn: "arn:cert", IsDefault: defaults[page] },
        ],
        NextMarker: page + 1 < defaults.length ? String(page + 1) : undefined,
      };
    });

  it("doesn't take the default certificate for a further one", async () => {
    const add = answer("addListenerCertificates");
    const remove = answer("removeListenerCertificates");
    pages(true);
    await expect(read(certificate, key, key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
    await certificate.delete(key, {} as never);
    expect(remove).not.toHaveBeenCalled();
    await certificate.create(key);
    expect(add).toHaveBeenCalledWith({
      ...LISTENER,
      Certificates: [{ CertificateArn: "arn:cert" }],
    });
  });

  it("finds the further one on a later page, and refuses to take it over", async () => {
    const add = answer("addListenerCertificates");
    const remove = answer("removeListenerCertificates");
    pages(true, false);
    await expect(read(certificate, key, key)).resolves.toEqual(key);
    await expect(certificate.create(key)).rejects.toThrow(
      "already has the certificate arn:cert",
    );
    expect(add).not.toHaveBeenCalled();
    await certificate.delete(key, {} as never);
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("is gone when its listener is", async () => {
    answer("describeListenerCertificates", missing);
    await expect(read(certificate, key, key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
    await expect(certificate.delete(key, {} as never)).resolves.toBeUndefined();
  });
});
