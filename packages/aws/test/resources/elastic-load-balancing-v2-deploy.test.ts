import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STSClient } from "@aws-sdk/client-sts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  AwsError,
  AwsNetworkError,
} from "@notation/blueprints-aws-elastic-load-balancing-v2";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph, type BaseResource } from "@notation/resource";
import { sources } from "@notation/std/resources";
import {
  ElasticLoadBalancingV2Listener as Listener,
  ElasticLoadBalancingV2ListenerCertificate as ListenerCertificate,
  ElasticLoadBalancingV2ListenerRule as ListenerRule,
  ElasticLoadBalancingV2LoadBalancer as LoadBalancer,
  ElasticLoadBalancingV2TargetGroup as TargetGroup,
} from "src/resources/elastic-load-balancing-v2";
import { elasticLoadBalancingV2Client } from "src/resources/elastic-load-balancing-v2/client";

// These tests run whole deploys, because the engine decides what gets into the
// state and what an interrupted create owns. AWS is faked at its clients.

const scope = { app: "shop", stage: "dev" };
const OIDC = "oidc-secret-value-1";
const OIDC_2 = "oidc-secret-value-2";
const HEADER = "header-secret-value-1";

type Entry = Record<string, any>;
type Pair = { Key: string; Value: string };

let directory: string;
let runtime: NodeDurableRuntime;
let live: Map<string, Entry>;
let tags: Map<string, Record<string, string>>;
let attributes: Map<string, Record<string, string>>;
let writes: [method: string, input: Entry][];
let output: string;
let executions: number;
/** Runs after the fake made a change, such as to lose its answer. */
let afterWrite: (method: string, input: Entry) => void;

const fail = (code: string, kind: "not found" | "already exists" | "refused") =>
  new AwsError({
    service: "elastic-load-balancing-v2",
    call: "AnyCall",
    message: `AWS says ${code}.`,
    code,
    status: 400,
    matched: { kind, code, status: 400 },
  });

const pairs = (list: Pair[] = []) =>
  Object.fromEntries(list.map(({ Key, Value }) => [Key, Value]));
const list = (values: Record<string, string>) =>
  Object.entries(values).map(([Key, Value]) => ({ Key, Value }));

function add(kind: string, ArnName: string, entry: Entry, Tags?: Pair[]) {
  const arn = `arn:aws:elasticloadbalancing:us-west-2:123456789012:${kind}/${live.size + 1}`;
  live.set(arn, { kind, [ArnName]: arn, ...entry });
  tags.set(arn, pairs(Tags));
  attributes.set(arn, { "some.default": "1" });
  return live.get(arn)!;
}

const get = (arn: string) => {
  const entry = live.get(arn);
  if (!entry) throw fail("NotFoundException", "not found");
  return entry;
};
const all = (kind: string, test: (entry: Entry) => boolean = () => true) =>
  [...live.values()].filter((entry) => entry.kind === kind && test(entry));

/** Adds what AWS adds to actions, and leaves the client secret out. */
const described = (actions: Entry[]) =>
  actions.map(({ AuthenticateOidcConfig, ...action }, index) => ({
    Order: index + 1,
    ...action,
    ...(action.TargetGroupArn && {
      ForwardConfig: {
        TargetGroups: [{ TargetGroupArn: action.TargetGroupArn, Weight: 1 }],
        TargetGroupStickinessConfig: { Enabled: false },
      },
    }),
    ...(AuthenticateOidcConfig && {
      AuthenticateOidcConfig: {
        SessionTimeout: 604800,
        Scope: "openid",
        ...AuthenticateOidcConfig,
        ClientSecret: undefined,
        UseExistingClientSecret: undefined,
      },
    }),
  }));

/** Keeps the secret of the old action if the new one asks for it. */
const stored = (actions: Entry[], old: Entry[] = []) =>
  actions.map((action) => {
    const oidc = action.AuthenticateOidcConfig;
    if (!oidc?.UseExistingClientSecret) return action;
    const ClientSecret = old.find((entry) => entry.AuthenticateOidcConfig)!
      .AuthenticateOidcConfig.ClientSecret;
    return { ...action, AuthenticateOidcConfig: { ...oidc, ClientSecret } };
  });

const setAttributes = (arn: string, input: Entry) => {
  get(arn);
  Object.assign(attributes.get(arn)!, pairs(input.Attributes));
};
const readAttributes = (arn: string) => {
  get(arn);
  return { Attributes: list(attributes.get(arn)!) };
};
const defined = (input: Entry) =>
  Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  );

const answers: Record<string, (input: any) => unknown> = {
  describeTargetGroups({ Names, TargetGroupArns }) {
    if (TargetGroupArns) return { TargetGroups: TargetGroupArns.map(get) };
    const found = all("group", (e) => Names.includes(e.TargetGroupName));
    if (found.length === 0) throw fail("TargetGroupNotFound", "not found");
    return { TargetGroups: found };
  },
  createTargetGroup({ Name, Tags, ...input }) {
    const entry = { ...defined(input), TargetGroupName: Name };
    return { TargetGroups: [add("group", "TargetGroupArn", entry, Tags)] };
  },
  modifyTargetGroup: ({ TargetGroupArn, ...input }) =>
    void Object.assign(get(TargetGroupArn), defined(input)),
  describeTargetGroupAttributes: (input) =>
    readAttributes(input.TargetGroupArn),
  modifyTargetGroupAttributes: (input) =>
    setAttributes(input.TargetGroupArn, input),
  deleteTargetGroup: (input) => void live.delete(input.TargetGroupArn),

  describeLoadBalancers({ Names, LoadBalancerArns }) {
    if (LoadBalancerArns) return { LoadBalancers: LoadBalancerArns.map(get) };
    const found = all("balancer", (e) => Names.includes(e.LoadBalancerName));
    if (found.length === 0) throw fail("LoadBalancerNotFound", "not found");
    return { LoadBalancers: found };
  },
  createLoadBalancer({ Name, Tags, Subnets, ...input }) {
    const entry = {
      Type: "application",
      IpAddressType: "ipv4",
      ...defined(input),
      LoadBalancerName: Name,
      DNSName: `${Name}.elb.amazonaws.com`,
      State: { Code: "active" },
      AvailabilityZones: Subnets.map((SubnetId: string) => ({ SubnetId })),
    };
    const created = add("balancer", "LoadBalancerArn", entry, Tags);
    return { LoadBalancers: [created] };
  },
  setSubnets({ LoadBalancerArn, Subnets }) {
    get(LoadBalancerArn).AvailabilityZones = Subnets.map(
      (SubnetId: string) => ({ SubnetId }),
    );
    return { IpAddressType: get(LoadBalancerArn).IpAddressType };
  },
  describeLoadBalancerAttributes: (input) =>
    readAttributes(input.LoadBalancerArn),
  modifyLoadBalancerAttributes: (input) =>
    setAttributes(input.LoadBalancerArn, input),
  deleteLoadBalancer({ LoadBalancerArn }) {
    const protection = attributes.get(LoadBalancerArn);
    if (protection?.["deletion_protection.enabled"] === "true") {
      throw fail("OperationNotPermitted", "refused");
    }
    live.delete(LoadBalancerArn);
  },

  describeListeners({ LoadBalancerArn, ListenerArns }) {
    const found: Entry[] = ListenerArns
      ? ListenerArns.map(get)
      : all("listener", (e) => e.LoadBalancerArn === LoadBalancerArn);
    return {
      Listeners: found.map((entry) => ({
        ...entry,
        DefaultActions: described(entry.DefaultActions),
      })),
    };
  },
  createListener({ Tags, ...input }) {
    const created = add("listener", "ListenerArn", defined(input), Tags);
    return { Listeners: [created] };
  },
  modifyListener({ ListenerArn, DefaultActions, ...input }) {
    const entry = get(ListenerArn);
    Object.assign(entry, defined(input));
    if (DefaultActions) {
      entry.DefaultActions = stored(DefaultActions, entry.DefaultActions);
    }
  },
  describeListenerAttributes: (input) => readAttributes(input.ListenerArn),
  modifyListenerAttributes: (input) => setAttributes(input.ListenerArn, input),
  deleteListener: (input) => void live.delete(input.ListenerArn),

  describeRules: ({ RuleArns }) => ({
    Rules: RuleArns.map(get).map((entry: Entry) => ({
      ...entry,
      Priority: String(entry.Priority),
      Actions: described(entry.Actions),
    })),
  }),
  createRule({ Tags, ...input }) {
    return { Rules: [add("rule", "RuleArn", defined(input), Tags)] };
  },
  modifyRule({ RuleArn, Actions, ...input }) {
    const entry = get(RuleArn);
    Object.assign(entry, defined(input));
    if (Actions) entry.Actions = stored(Actions, entry.Actions);
  },
  setRulePriorities: ({ RulePriorities: [{ RuleArn, Priority }] }) =>
    void Object.assign(get(RuleArn), { Priority }),
  deleteRule: (input) => void live.delete(input.RuleArn),

  describeListenerCertificates: ({ ListenerArn }) => ({
    Certificates: [
      ...(get(ListenerArn).Certificates ?? []).map((entry: Entry) => ({
        ...entry,
        IsDefault: true,
      })),
      ...(get(ListenerArn).further ?? []).map((CertificateArn: string) => ({
        CertificateArn,
        IsDefault: false,
      })),
    ],
  }),
  addListenerCertificates({ ListenerArn, Certificates }) {
    const listener = get(ListenerArn);
    listener.further = [
      ...(listener.further ?? []),
      Certificates[0].CertificateArn,
    ];
  },
  removeListenerCertificates({ ListenerArn, Certificates }) {
    const listener = get(ListenerArn);
    listener.further = listener.further.filter(
      (arn: string) => arn !== Certificates[0].CertificateArn,
    );
  },

  describeTags: ({ ResourceArns: [ResourceArn] }) => ({
    TagDescriptions: [{ ResourceArn, Tags: list(tags.get(ResourceArn) ?? {}) }],
  }),
  addTags: ({ ResourceArns, Tags }) =>
    void Object.assign(tags.get(ResourceArns[0])!, pairs(Tags)),
  removeTags({ ResourceArns, TagKeys }) {
    for (const key of TagKeys) delete tags.get(ResourceArns[0])![key];
  },
};

beforeEach(() => {
  vi.stubEnv("AWS_PROFILE", undefined);
  vi.stubEnv("AWS_ACCESS_KEY_ID", "test");
  vi.stubEnv("AWS_SECRET_ACCESS_KEY", "test");
  vi.stubEnv("OIDC_SECRET", OIDC);
  vi.stubEnv("HEADER_SECRET", HEADER);
  // Deploy checks the account with the built package, which shares this client.
  vi.spyOn(STSClient.prototype, "send").mockImplementation(async () => ({
    Account: "123456789012",
    Arn: "arn:aws:iam::123456789012:user/test",
  }));
  directory = mkdtempSync(join(tmpdir(), "elb-"));
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: join(directory, "state.db"),
  });
  [live, tags, attributes] = [new Map(), new Map(), new Map()];
  writes = [];
  output = "";
  executions = 0;
  afterWrite = () => {};
  for (const [method, answer] of Object.entries(answers)) {
    vi.spyOn(elasticLoadBalancingV2Client() as any, method).mockImplementation(
      async (input: any) => {
        if (method.startsWith("describe")) return answer(input);
        writes.push([method, input]);
        const result = answer(input) ?? {};
        afterWrite(method, input);
        return result;
      },
    );
  }
});

afterEach(() => {
  runtime.close();
  rmSync(directory, { recursive: true });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function run(workflowId: "deploy" | "destroy", declare: () => void) {
  const { resources } = await collectResourceGraph(declare, { scope });
  const options = {
    runtime,
    resources,
    registry: createResourceRegistry([
      TargetGroup,
      LoadBalancer,
      Listener,
      ListenerRule,
      ListenerCertificate,
    ]),
    emit: (event: unknown) => {
      output += JSON.stringify(event);
    },
    executionId: `${workflowId}-${++executions}`,
    params: { approval: "all" as const },
  };
  writes = [];
  try {
    await (workflowId === "deploy"
      ? runHoldingDeployment({ ...options, workflowId })
      : runHoldingDeployment({ ...options, workflowId }));
  } catch (error) {
    for (let cause: any = error; cause; cause = cause.cause) {
      output += `${cause.message}\n${cause.stack}\n`;
    }
    throw error;
  }
}

/** Everything that the deploys stored or reported. */
const recorded = () =>
  output +
  readdirSync(directory)
    .map((file) => readFileSync(join(directory, file), "latin1"))
    .join("");

const methods = () => writes.map(([method]) => method);
const sent = (method: string) =>
  writes.filter(([name]) => name === method).map(([, input]) => input);

const secret = (key: string) =>
  new sources.Env(key, {
    config: { key, version: process.env[key] === OIDC_2 ? "2" : "1" },
  });

function site({
  path = "/api/*",
  issuer = "https://login.example.org",
  balancer = {},
}: { path?: string; issuer?: string; balancer?: object } = {}) {
  const oidc = secret("OIDC_SECRET").credentials.value;
  const header = secret("HEADER_SECRET").credentials.value;
  const group = new TargetGroup("group", {
    config: {
      TargetGroupName: "shop-web",
      TargetType: "ip",
      Protocol: "HTTP",
      Port: 80,
      VpcId: "vpc-1",
      Attributes: { "deregistration_delay.timeout_seconds": "30" },
    },
  });
  const TargetGroupArn = group.outputRef("TargetGroupArn");
  const shop = new LoadBalancer("shop", {
    config: {
      LoadBalancerName: "shop",
      Subnets: ["subnet-1", "subnet-2"],
      SecurityGroups: ["sg-1"],
      ...balancer,
    },
  });
  const signIn = {
    Type: "authenticate-oidc" as const,
    AuthenticateOidcConfig: {
      Issuer: issuer,
      AuthorizationEndpoint: `${issuer}/authorize`,
      TokenEndpoint: `${issuer}/token`,
      UserInfoEndpoint: `${issuer}/user`,
      ClientId: "shop",
    },
  };
  const https = new Listener("https", {
    config: {
      LoadBalancerArn: shop.outputRef("LoadBalancerArn"),
      Protocol: "HTTPS",
      Port: 443,
      Certificates: [{ CertificateArn: "arn:default" }],
      DefaultActions: [signIn, { Type: "forward", TargetGroupArn }],
      OidcClientSecret: oidc,
      Attributes: { "routing.http.response.server.enabled": "false" },
    },
  });
  const ListenerArn = https.outputRef("ListenerArn");
  new ListenerRule("api", {
    config: {
      ListenerArn,
      Priority: 10,
      Conditions: [
        { Field: "path-pattern", PathPatternConfig: { Values: [path] } },
      ],
      SecretHeaders: { "X-Origin-Verify": header },
      Actions: [signIn, { Type: "forward", TargetGroupArn }],
      OidcClientSecret: oidc,
    },
  });
  new ListenerCertificate("extra", {
    config: { ListenerArn, CertificateArn: "arn:extra" },
  });
}

it("keeps the secrets out of the state, the events and the errors", async () => {
  await run("deploy", site);
  expect(sent("createListener")[0]!.DefaultActions[0]).toMatchObject({
    AuthenticateOidcConfig: { ClientSecret: OIDC },
  });
  expect(sent("createRule")[0]).toMatchObject({
    Conditions: [
      { Field: "path-pattern" },
      {
        Field: "http-header",
        HttpHeaderConfig: {
          HttpHeaderName: "X-Origin-Verify",
          Values: [HEADER],
        },
      },
    ],
  });

  await run("deploy", site);
  expect(writes).toEqual([]);

  // A change next to the secrets keeps them.
  const moved = () => site({ path: "/v2/*", issuer: "https://id.example.org" });
  await run("deploy", moved);
  expect(methods().sort()).toEqual(["modifyListener", "modifyRule"]);
  for (const actions of [
    sent("modifyListener")[0]!.DefaultActions,
    sent("modifyRule")[0]!.Actions,
  ]) {
    expect(actions[0].AuthenticateOidcConfig).toMatchObject({
      Issuer: "https://id.example.org",
      UseExistingClientSecret: true,
    });
    expect(actions[0].AuthenticateOidcConfig).not.toHaveProperty(
      "ClientSecret",
    );
  }
  expect(all("rule")[0]!.Conditions[1].HttpHeaderConfig.Values).toEqual([
    HEADER,
  ]);

  // A new secret is sent, and nothing else changes.
  vi.stubEnv("OIDC_SECRET", OIDC_2);
  await run("deploy", moved);
  expect(methods().sort()).toEqual(["modifyListener", "modifyRule"]);
  expect(all("rule")[0]!.Actions[0].AuthenticateOidcConfig.ClientSecret).toBe(
    OIDC_2,
  );
  expect(sent("modifyRule")[0]!.Conditions).toBeUndefined();

  // AWS quotes the request in its refusal.
  const thrown = new AwsError({
    service: "elastic-load-balancing-v2",
    call: "ModifyRule",
    message: `The condition '${HEADER}' is not valid`,
    code: "ValidationError",
    status: 400,
  });
  afterWrite = (method) => {
    if (method === "modifyRule") throw thrown;
  };
  await expect(
    run("deploy", () => site({ path: "/v3/*", issuer: "https://a.org" })),
  ).rejects.toThrow("is not valid");

  const text = recorded();
  expect(text).toContain("https://id.example.org");
  for (const value of [OIDC, OIDC_2, HEADER]) {
    expect(text.includes(value)).toBe(false);
  }
});

it("repairs what someone changed outside deploy, without storing it", async () => {
  await run("deploy", site);
  const [group] = all("group");
  const [balancer] = all("balancer");
  const [listener] = all("listener");
  const [rule] = all("rule");
  const before = structuredClone([...live.values()]);
  attributes.get(group!.TargetGroupArn)![
    "deregistration_delay.timeout_seconds"
  ] = "300";
  balancer!.AvailabilityZones = [{ SubnetId: "subnet-1" }];
  listener!.DefaultActions = [
    { Type: "fixed-response", FixedResponseConfig: { StatusCode: "503" } },
  ];
  listener!.further = [];
  rule!.Conditions = [
    {
      Field: "http-header",
      HttpHeaderConfig: { HttpHeaderName: "X-Other", Values: ["their-secret"] },
    },
  ];

  await run("deploy", site);
  expect(methods().sort()).toEqual([
    "addListenerCertificates",
    "modifyListener",
    "modifyRule",
    "modifyTargetGroupAttributes",
    "setSubnets",
  ]);
  expect([...live.values()]).toEqual(before);
  for (const value of [OIDC, HEADER, "their-secret"]) {
    expect(recorded().includes(value)).toBe(false);
  }

  await run("deploy", site);
  expect(writes).toEqual([]);
});

it("deletes in an order that AWS accepts, but not under protection", async () => {
  const safe = (enabled: string) => () =>
    site({
      balancer: { Attributes: { "deletion_protection.enabled": enabled } },
    });
  await run("deploy", safe("true"));

  await expect(run("deploy", () => {})).rejects.toThrow(
    "has deletion protection",
  );
  expect(writes).toEqual([]);

  await run("deploy", safe("false"));
  await run("destroy", safe("false"));
  expect(live.size).toBe(0);
  const order = methods();
  const position = (method: string) => order.indexOf(method);
  expect(position("deleteRule")).toBeLessThan(position("deleteListener"));
  expect(position("removeListenerCertificates")).toBeLessThan(
    position("deleteListener"),
  );
  expect(position("deleteListener")).toBeLessThan(
    position("deleteLoadBalancer"),
  );
  expect(position("deleteListener")).toBeLessThan(
    position("deleteTargetGroup"),
  );
});

const lostReply = (lost: string) => (method: string) => {
  if (method !== lost) return;
  throw new AwsNetworkError({
    service: "elastic-load-balancing-v2",
    call: method,
    message: "socket hang up",
  });
};

it("keeps a load balancer whose create lost its reply until someone deletes it", async () => {
  const declare = () => {
    new LoadBalancer("shop", {
      config: { LoadBalancerName: "shop", Subnets: ["subnet-1"] },
    });
  };
  afterWrite = lostReply("createLoadBalancer");
  await expect(run("deploy", declare)).rejects.toThrow("socket hang up");
  afterWrite = () => {};

  await expect(run("destroy", declare)).rejects.toThrow("Cannot confirm");
  await expect(run("deploy", declare)).rejects.toThrow(
    "already has the load balancer shop",
  );
  expect(writes).toEqual([]);
  expect(all("balancer")).toHaveLength(1);

  live.clear();
  await run("deploy", declare);
  expect(all("balancer")).toHaveLength(1);
});

it("sets the attributes of the same load balancer after a lost reply", async () => {
  const declare = () => {
    new LoadBalancer("shop", {
      config: {
        LoadBalancerName: "shop",
        Subnets: ["subnet-1"],
        Attributes: { "idle_timeout.timeout_seconds": "120" },
      },
    });
  };
  let lose = true;
  afterWrite = (method) => {
    if (lose && method === "modifyLoadBalancerAttributes") {
      lose = false;
      lostReply(method)(method);
    }
  };
  await run("deploy", declare);
  expect(methods()).toEqual([
    "createLoadBalancer",
    "modifyLoadBalancerAttributes",
    "modifyLoadBalancerAttributes",
  ]);
  await run("deploy", declare);
  expect(writes).toEqual([]);
});

it.each<[string, () => BaseResource | void, () => void]>([
  [
    "target group",
    () => void add("group", "TargetGroupArn", { TargetGroupName: "shop" }),
    () => {
      new TargetGroup("shop", { config: { TargetGroupName: "shop" } });
    },
  ],
  [
    "listener",
    () =>
      void add("listener", "ListenerArn", {
        LoadBalancerArn: "arn:lb",
        Port: 80,
        DefaultActions: [],
      }),
    () => {
      new Listener("shop", {
        config: {
          LoadBalancerArn: "arn:lb",
          Protocol: "HTTP",
          Port: 80,
          DefaultActions: [{ Type: "forward", TargetGroupArn: "arn:tg" }],
        },
      });
    },
  ],
])("doesn't take over or delete an existing %s", async (_, make, declare) => {
  make();
  await expect(run("deploy", declare)).rejects.toThrow(
    "Refusing to take over an existing",
  );
  expect(writes).toEqual([]);
  await run("destroy", declare);
  expect(live.size).toBe(1);
});
