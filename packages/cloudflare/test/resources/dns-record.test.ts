import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPlan } from "@notation/reconciler";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { DNSRecord, type DNSRecordCreateParams } from "src/resources/dns";
import { calls, fail, mockFetch, ok, type Call } from "../mock-api";

const RECORDS_URL =
  "https://api.cloudflare.com/client/v4/zones/zone/dns_records";
const RECORD_URL = `${RECORDS_URL}/rec`;
const ZONE_URL = "https://api.cloudflare.com/client/v4/zones/zone";

const params = {
  ZoneId: "zone",
  Type: "A",
  RecordName: "www.example.com",
  Content: "192.0.2.1",
  Ttl: 300,
  Comment: "Web",
} satisfies DNSRecordCreateParams;

const key = { ZoneId: "zone", RecordId: "rec" };

const stored = {
  id: "rec",
  type: "A",
  name: "www.example.com",
  content: "192.0.2.1",
  proxiable: true,
  proxied: false,
  ttl: 300,
  settings: {},
  meta: {},
  comment: "Web",
  tags: [],
  created_on: "2026-12-01T00:00:00Z",
  modified_on: "2026-12-01T00:00:00Z",
};

const declare = (config: object) =>
  new DNSRecord("record:www", { config: config as DNSRecordCreateParams });

const record = declare(params);

const page = (...records: object[]) =>
  Response.json({
    success: true,
    errors: [],
    messages: [],
    result: records,
    result_info: { count: records.length, page: 1, per_page: 5000 },
  });

const missing = () => fail(404, 81044, "Record does not exist.");
const identical = () => fail(400, 81058, "An identical record already exists.");

const isList = (call: Call) =>
  call.method === "GET" && call.url.startsWith(`${RECORDS_URL}?`);

const zone = () => ok({ id: "zone", name: "example.com" });

/**
 * Mocks the calls of a create. Each list of the zone's records takes the next
 * response of `lists`, and the create call gets the response `created`.
 */
function mockCreate(created: () => Response, ...lists: Response[]) {
  mockFetch((call) => {
    if (call.url === ZONE_URL) return zone();
    return isList(call) ? (lists.shift() ?? page()) : created();
  });
}

/** The methods of the calls to the zone's records. */
const methods = () =>
  calls.filter((call) => call.url !== ZONE_URL).map((call) => call.method);

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("creating a DNSRecord", () => {
  it("checks for an identical record, then creates the record", async () => {
    mockCreate(() => ok(stored));

    await expect(record.create(params)).resolves.toEqual({ RecordId: "rec" });

    const [, list, create] = calls;
    expect(Object.fromEntries(new URL(list!.url).searchParams)).toEqual({
      "name.exact": "www.example.com",
      type: "A",
      per_page: "5000",
    });
    expect([create!.method, create!.url]).toEqual(["POST", RECORDS_URL]);
    expect(JSON.parse(create!.body as string)).toEqual({
      type: "A",
      name: "www.example.com",
      content: "192.0.2.1",
      ttl: 300,
      proxied: false,
      comment: "Web",
    });
  });

  it("creates a record beside others of its name and type", async () => {
    mockCreate(() => ok(stored), page({ ...stored, content: "192.0.2.2" }));

    await expect(record.create(params)).resolves.toEqual({ RecordId: "rec" });
  });

  it("creates a URI record beside one that differs only in its priority", async () => {
    const uri = {
      ZoneId: "zone",
      Type: "URI",
      RecordName: "www.example.com",
      Data: { weight: 1, target: "https://example.com/" },
      Priority: 20,
    } satisfies DNSRecordCreateParams;
    const other = { ...stored, type: "URI", data: uri.Data, priority: 10 };
    mockCreate(() => ok(stored), page(other));

    await expect(record.create(uri)).resolves.toEqual({ RecordId: "rec" });
  });

  it("doesn't take over an identical record", async () => {
    mockCreate(() => ok(stored), page({ ...stored, ttl: 1, comment: null }));

    await expect(record.create(params)).rejects.toThrow(
      "The Cloudflare zone zone already has an identical A record for www.example.com. Deploy doesn't take over a record that it didn't create.",
    );
    expect(methods()).toEqual(["GET"]);
  });

  it("doesn't take over an identical record that was made after the check", async () => {
    mockCreate(identical);

    await expect(record.create(params)).rejects.toThrow(
      "already has an identical A record",
    );
  });

  it.each([
    [
      81053,
      "An A, AAAA, or CNAME record with that host already exists. For more details, refer to <https://example.com/>.",
    ],
    [81062, "A DNS record managed by Workers already exists on that host."],
  ])(
    "fails with Cloudflare's message when another record is in the way: %i",
    async (code, message) => {
      mockCreate(() => fail(400, code, message));

      await expect(record.create(params)).rejects.toMatchObject({
        name: "ResourceAlreadyExistsError",
        message,
      });
    },
  );

  it("finds the record that a create with an unknown outcome made", async () => {
    mockCreate(() => fail(500, 1, "internal error"), page(), page(stored));

    await expect(record.create(params)).resolves.toEqual({ RecordId: "rec" });
    expect(methods()).toEqual(["GET", "POST", "GET"]);
  });

  it("finds a record by its data", async () => {
    const caa = {
      ZoneId: "zone",
      Type: "CAA",
      RecordName: "www.example.com",
      Data: { flags: 0, tag: "issue", value: "a.example" },
    } satisfies DNSRecordCreateParams;
    const { content: _, ...rest } = stored;
    const other = { ...rest, type: "CAA", id: "other" };
    mockCreate(
      () => fail(500, 1, "internal error"),
      page(),
      page(
        { ...other, data: { flags: 0, tag: "issue", value: "b.example" } },
        { ...other, id: "rec", data: caa.Data, content: '0 issue "a.example"' },
      ),
    );

    await expect(record.create(caa)).resolves.toEqual({ RecordId: "rec" });
  });

  it.each([
    ["doesn't find the record", () => page()],
    ["fails", () => fail(500, 1, "internal error")],
  ])(
    "reports a create as unknown when the lookup after it %s",
    async (_name, lookup) => {
      mockCreate(() => fail(500, 1, "internal error"), page(), lookup());

      await expect(record.create(params)).rejects.toBeInstanceOf(
        ResourceCreationUnknownError,
      );
    },
  );

  it("tries again after a rate limit, without a lookup", async () => {
    mockCreate(() => fail(400, 971, "Please wait"));

    await expect(record.create(params)).rejects.toBeInstanceOf(
      ResourceOperationPendingError,
    );
    expect(methods()).toEqual(["GET", "POST"]);
  });

  it.each(["www", "@", "www.example.org", "wwwexample.com"])(
    "refuses the name %s, which isn't in the zone, before it writes",
    async (RecordName) => {
      mockCreate(() => ok(stored));

      await expect(record.create({ ...params, RecordName })).rejects.toThrow(
        `The name ${RecordName} isn't in the Cloudflare zone example.com.`,
      );
      expect(methods()).toEqual([]);
    },
  );
});

describe("reading, updating and deleting a DNSRecord", () => {
  it("reads the params that deploy compares", async () => {
    mockFetch(() => ok({ ...stored, comment: null }));

    await expect(record.read!(key)).resolves.toEqual({
      ...key,
      ...params,
      Proxied: false,
      Comment: "",
    });
  });

  it("reads an altitude without its rounding error", async () => {
    const data = { altitude: 10.10000000000582, size: 1 };
    mockFetch(() => ok({ ...stored, type: "LOC", data }));

    await expect(record.read!(key)).resolves.toMatchObject({
      Data: { altitude: 10.1, size: 1 },
    });
  });

  it("reads a missing record as not found, and deletes it without an error", async () => {
    mockFetch(missing);

    await expect(record.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
    await expect(record.delete(key, {} as any)).resolves.toBeUndefined();
  });

  it("doesn't take a permission error for a missing record", async () => {
    mockFetch(() => fail(403, 10000, "Authentication error"));

    for (const call of [record.read!(key), record.delete(key, {} as any)]) {
      await expect(call).rejects.toMatchObject({ status: 403 });
    }
  });

  it("sends every param on an update, so that a removed one gets its default", async () => {
    mockFetch(() => ok(stored));
    const { Ttl: _ttl, Comment: _comment, ...rest } = params;

    await record.update!(key, { Ttl: 1, Comment: "" } as any, rest, {} as any);

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "PATCH", url: RECORD_URL });
    expect(JSON.parse(calls[0]!.body as string)).toEqual({
      type: "A",
      name: "www.example.com",
      content: "192.0.2.1",
      ttl: 1,
      proxied: false,
      comment: "",
    });
  });

  it("explains an update that would make the record identical to another", async () => {
    mockFetch(identical);

    await expect(
      record.update!(key, { Content: "192.0.2.1" } as any, params, {} as any),
    ).rejects.toThrow(
      "already has another A record for www.example.com with this value. If your code removes or changes that record, deploy that change first.",
    );
  });

  it("refuses a rename to a name that isn't in the zone, before it writes", async () => {
    mockFetch(zone);
    const changed = { ...params, RecordName: "www.exmaple.com" };

    await expect(
      record.update!(key, changed, changed, {} as any),
    ).rejects.toThrow("www.exmaple.com isn't in the Cloudflare zone");
    expect(methods()).toEqual([]);
  });
});

// Each expected value is what Cloudflare returned for the value beside it. The
// exceptions are the last two SVCB values, which Cloudflare refuses.
describe("the form that Cloudflare stores", () => {
  const at = (config: object) =>
    declare({ ZoneId: "zone", RecordName: "a.example.com", ...config })
      .getParams()
      .then((all) => all as DNSRecordCreateParams);

  it.each([
    ["WWW.Example.com.", "www.example.com"],
    ["bücher.example.com", "xn--bcher-kva.example.com"],
    ["*.example.com", "*.example.com"],
  ])("names %s as %s", async (RecordName, name) => {
    const config = { Type: "A", Content: "192.0.2.1", RecordName };
    expect((await at(config)).RecordName).toBe(name);
  });

  it.each([
    ["A", " 192.0.2.1 ", "192.0.2.1"],
    ["AAAA", "2001:DB8:0:0:0:0:0:1", "2001:db8::1"],
    ["AAAA", "::ffff:192.0.2.1", "::ffff:192.0.2.1"],
    ["AAAA", "::1.2.3.4", "::102:304"],
    ["CNAME", "T.Example.com.", "t.example.com"],
    ["NS", "faß.example.com", "xn--fa-hia.example.com"],
    ["TXT", " a  b ", "a  b"],
    ["TXT", 'a "b"', 'a "b"'],
    ["TXT", '"a""b"  "c"', '"a" "b" "c"'],
    ["TXT", '"a" ""', '"a" ""'],
    ["TXT", '"a\\;b"', '"a;b"'],
    ["TXT", '"a" b "c"', '"a" "b" "c"'],
    ["TXT", '"a"b"c"', '"a" "b" "c"'],
    ["TXT", '"a" é\\;\\ b "c"', '"a" "\\195\\169; b" "c"'],
    ["TXT", '"a" b\\"', '"a" "b\\""'],
    ["TXT", '"a" (b "c") "d"', '"a" "b" "c" "d"'],
    ["TXT", `"a" ${"b".repeat(256)} "c"`, `"a" "${"b".repeat(255)}" "b" "c"`],
    ["TXT", '"', '"'],
    ["TXT", '"a" "b', '"a" "b'],
    ["TXT", '("a" "b")', '("a" "b")'],
    ["TXT", '"ünï"', '"\\195\\188n\\195\\175"'],
    ["TXT", `"${"a".repeat(300)}"`, `"${"a".repeat(255)}" "${"a".repeat(45)}"`],
  ])("writes the %s content %s as %s", async (Type, Content, expected) => {
    expect((await at({ Type, Content })).Content).toBe(expected);
  });

  it("removes the tabs and line breaks of a CERT certificate", async () => {
    const Data = {
      type: 1,
      key_tag: 1,
      algorithm: 8,
      certificate: "\n\tAQID\n\tBAUG\n",
    };
    expect((await at({ Type: "CERT", Data })).Data).toEqual({
      ...Data,
      certificate: "AQIDBAUG",
    });
  });

  const service = { priority: 1, target: ".", value: "" };
  const srv = { priority: 1, weight: 2, port: 443 };
  const caa = { flags: 0, tag: "issue" };

  it.each([
    ["CAA", { ...caa, value: 'a"b' }, { value: 'a\\"b' }],
    ["CAA", { ...caa, value: "a\\b" }, { value: "ab" }],
    ["SRV", { ...srv, target: "T.example.com." }, { target: "t.example.com" }],
    ["SRV", { ...srv, target: "." }, { target: "." }],
    [
      "HTTPS",
      { ...service, target: "t.example.com" },
      { target: "t.example.com." },
    ],
    [
      "SVCB",
      { ...service, value: 'no-default-alpn  alpn=h2 ipv6hint="2001:DB8::1"' },
      { value: 'no-default-alpn="" alpn="h2" ipv6hint="2001:db8::1"' },
    ],
    [
      "SSHFP",
      { algorithm: 4, type: 2, fingerprint: "ab" },
      { fingerprint: "AB" },
    ],
    ["SVCB", { ...service, value: 'alpn = "h2"' }, { value: 'alpn = "h2"' }],
    ["SVCB", { ...service, value: 'alpn="h2' }, { value: 'alpn="h2' }],
  ])("writes the %s data %j with %j", async (Type, Data, changed) => {
    expect((await at({ Type, Data })).Data).toEqual({ ...Data, ...changed });
  });

  it.each([
    ["port=0443", 'port="443"'],
    ["port=000", 'port="0"'],
    ['key65333="a b"', 'key65333="a\\ b"'],
    ["key65333=a\\;b\\ c port=1", 'key65333="a\\;b\\ c" port="1"'],
    ['key65333="a\\bc;\\065\\032"', 'key65333="abc\\;A\\ "'],
    ['key65333="ü\\"\\\\"', 'key65333="\\195\\188\\"\\\\"'],
    ["key65333", 'key65333=""'],
  ])("writes the service parameters %s as %s", async (value, expected) => {
    const Data = { ...service, value };
    expect((await at({ Type: "HTTPS", Data })).Data).toEqual({
      ...service,
      value: expected,
    });
  });

  it("trims a comment", async () => {
    const config = { Type: "A", Content: "192.0.2.1", Comment: " x " };
    expect((await at(config)).Comment).toBe("x");
  });
});

describe("a config that Cloudflare would refuse or partly ignore", () => {
  const host = { ZoneId: "zone", RecordName: "a.example.com" };
  const address = { Type: "A", Content: "192.0.2.1" };
  const caa = {
    Type: "CAA",
    Data: { flags: 0, tag: "issue", value: "a.example" },
  };
  const loc = {
    lat_degrees: 51,
    lat_minutes: 30,
    lat_seconds: 12.5,
    lat_direction: "N",
    long_degrees: 0,
    long_minutes: 7,
    long_seconds: 39,
    long_direction: "W",
    altitude: 10,
    size: 1,
    precision_horz: 10,
    precision_vert: 10,
  };

  it.each([
    [{ Type: "A" }, "needs Content"],
    [{ ...address, Data: caa.Data }, "can't have Data. Set Content"],
    [{ Type: "CAA" }, "needs Data"],
    [{ ...caa, Content: '0 issue "a"' }, "can't have Content. Set Data"],
    [{ Type: "MX", Content: "m.example.com" }, "needs Priority"],
    [{ ...address, Priority: 1 }, "can't have Priority"],
    [
      {
        Type: "SRV",
        Priority: 1,
        Data: { priority: 1, weight: 1, port: 1, target: "." },
      },
      "can't have Priority. Set priority in Data",
    ],
    [{ Type: "TXT", Content: "a", Proxied: true }, "can't be proxied"],
    [{ ...address, Proxied: true, Ttl: 300 }, "its TTL is always automatic"],
    [
      { Type: "CAA", Data: { priority: 1, weight: 1, port: 1, target: "." } },
      "has invalid Data. flags: ",
    ],
    [
      { Type: "CAA", Data: { flags: 0, tag: "issue" } },
      "The CAA record a.example.com has invalid Data. value: ",
    ],
    [
      { Type: "LOC", Data: { ...loc, size: 1.5 } },
      "size: Cloudflare can't store 1.5 metres exactly",
    ],
    [
      { Type: "LOC", Data: { ...loc, lat_seconds: 1.005 } },
      "lat_seconds: Cloudflare can't store 1.005 seconds exactly",
    ],
  ])("fails for %j", async (config, message) => {
    const plan = async () => declare({ ...host, ...config }).planParams();
    await expect(plan()).rejects.toThrow(message);
  });

  it.each([
    '""',
    '"" ""',
    '"\\"',
    '"a" b"',
    '"a";"b"',
    '"a" ; "b"',
    '"a" ( "b"',
    '"a" ) "b"',
  ])("fails for the TXT content %s", async (Content) => {
    const plan = async () =>
      declare({ ...host, Type: "TXT", Content }).planParams();
    await expect(plan()).rejects.toThrow(
      "has invalid Content. Content that starts and ends with a quote",
    );
  });

  const service = { priority: 1, target: "." };
  const tlsa = { usage: 3, selector: 1, matching_type: 1 };
  const cert = { type: 1, key_tag: 1, algorithm: 8 };
  const sshfp = { algorithm: 4, type: 2 };
  const ds = { key_tag: 1, algorithm: 8, digest_type: 2 };
  const hex = "Use pairs of hexadecimal digits";
  const port = "port must be a number from 0 to 65535";

  it.each([
    ["HTTPS", service, "value", "ALPN=h2", "Write the key ALPN in lower case"],
    ["HTTPS", service, "value", "port=abc", port],
    ["HTTPS", service, "value", "port=65536", port],
    ["SVCB", service, "value", "port", port],
    [
      "HTTPS",
      service,
      "value",
      "ipv6hint=2001:db8::1,::FFFF:C000:201",
      "ipv6hint can't have an IPv4-mapped address",
    ],
    [
      "HTTPS",
      service,
      "value",
      'alpn="h2\t"',
      "can't have a control character",
    ],
    ["TLSA", tlsa, "certificate", "", "Invalid length"],
    ["TLSA", tlsa, "certificate", "a b", hex],
    ["SMIMEA", tlsa, "certificate", "abc", hex],
    ["SSHFP", sshfp, "fingerprint", "zz", hex],
    ["DS", ds, "digest", "abc", hex],
    ["CERT", cert, "certificate", "AQIDBA", "Use Base64 with its padding"],
    ["CERT", cert, "certificate", "AQ ID", "Use Base64 with its padding"],
    ["CERT", cert, "certificate", "AR==", "Use Base64 with its padding"],
  ])(
    "fails for %s data %j with the %s %j",
    async (Type, data, member, value, message) => {
      const Data = { ...data, [member]: value };
      const plan = async () => declare({ ...host, Type, Data }).planParams();
      await expect(plan()).rejects.toThrow(message);
    },
  );

  it.each([
    { Content: " " },
    { Ttl: 29 },
    { Ttl: 86401 },
    { Comment: "a\nb" },
    { Type: "ALIAS" },
    { Priority: 65536 },
  ])("rejects %j", (changes) => {
    expect(() => declare({ ...host, ...address, ...changes })).toThrow(
      /Invalid /,
    );
  });
});

describe("a plan for a DNSRecord", () => {
  const plan = async (config: object, recorded: object = params) => {
    const { nodes } = await createPlan({
      app: "app",
      stage: "test",
      resources: [declare(config)],
      state: stateWith(recorded),
      driftDetection: true,
      deploymentId: "app:test",
    });
    return nodes[0];
  };

  it("changes nothing when the read returns the config in another form", async () => {
    mockFetch(() => ok(stored));
    const config = { ...params, RecordName: "WWW.example.com." };

    await expect(plan(config)).resolves.toMatchObject({ decision: "noop" });
  });

  it("changes nothing when unset params have their defaults", async () => {
    mockFetch(() => ok({ ...stored, ttl: 1, comment: null }));
    const { Ttl: _ttl, Comment: _comment, ...config } = params;

    await expect(plan(config, config)).resolves.toMatchObject({
      decision: "noop",
    });
  });

  it("updates a record that was changed outside notation", async () => {
    mockFetch(() => ok({ ...stored, content: "192.0.2.9" }));

    await expect(plan(params)).resolves.toMatchObject({
      decision: "drift-update",
    });
  });

  it("deletes the old record first when the type changes", async () => {
    mockFetch(() => ok(stored));
    const config = { ...params, Type: "CNAME", Content: "a.example.com" };

    await expect(plan(config)).resolves.toMatchObject({
      decision: "replace",
      replaceOrder: "delete-first",
      replaceFields: [{ name: "Type", known: true }],
    });
  });
});

/** Returns a state in which `cloudflare:dns-record:record:www` has the params `recorded`. */
function stateWith(recorded: object) {
  const entry = {
    version: 1,
    id: "cloudflare:dns-record:record:www",
    type: "cloudflare/dns/DNSRecord",
    provider: "@notation/cloudflare/resources",
    config: {},
    params: recorded,
    output: { ...recorded, RecordId: "rec" },
    dependsOn: [],
    lastOperation: "create" as const,
    lastOperationAt: "2026-12-01T00:00:00.000Z",
  } as any;
  return {
    get: async (id: string) => (id === entry.id ? entry : undefined),
    values: async () => [entry],
  };
}
