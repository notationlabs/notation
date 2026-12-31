import { beforeAll, describe, expect, it } from "vitest";
import type { DNSRecordCreateParams } from "src/resources/dns";
import { describeE2e, runPrefix, useProject } from "../e2e";

// A zone in the test account. The tests only touch records whose name has
// `runPrefix`.
const zoneName = process.env.NOTATION_E2E_CLOUDFLARE_ZONE_NAME!;
const zoneId = process.env.NOTATION_E2E_CLOUDFLARE_ZONE_ID!;
const describeWithZone = zoneName && zoneId ? describeE2e : describe.skip;

type RecordConfig = Omit<DNSRecordCreateParams, "ZoneId">;

type CloudflareRecord = {
  id: string;
  type: string;
  name: string;
  content: string;
  ttl: number;
  proxied: boolean;
  comment: string | null;
  modified_on: string;
};

type Envelope<T> = { success: boolean; errors: object[]; result: T };

/** Calls the API of the zone's records, and returns the envelope. */
async function records<T>(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path = "",
  body?: object,
): Promise<Envelope<T>> {
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/zones/${zoneId}/dns_records${path}`,
    {
      method,
      headers: {
        Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: body && JSON.stringify(body),
    },
  );
  return (await response.json()) as Envelope<T>;
}

/** The records whose name has `runPrefix`, sorted by name and type. */
async function recordsOfRun(): Promise<CloudflareRecord[]> {
  const response = await records<CloudflareRecord[]>(
    "GET",
    `?name.contains=${runPrefix}&per_page=1000`,
  );
  if (!response.success) {
    throw new Error(
      `Listing the records failed: ${JSON.stringify(response.errors)}`,
    );
  }
  const sortKey = (record: CloudflareRecord) => `${record.name} ${record.type}`;
  return response.result.sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
}

describeWithZone("DNSRecord", () => {
  const project = useProject();
  const nameOf = (label: string) => `${label}.${runPrefix}.${zoneName}`;

  // Some names and values are written differently from how Cloudflare returns
  // them. The second deploy shows that deploy doesn't treat this as a change.
  const config: Record<string, RecordConfig> = {
    "record:web": {
      Type: "A",
      RecordName: nameOf("web"),
      Content: "192.0.2.1",
      Ttl: 300,
      Comment: "Web",
    },
    "record:proxied": {
      Type: "A",
      RecordName: nameOf("proxied"),
      Content: "192.0.2.1",
      Proxied: true,
    },
    "record:ipv6": {
      Type: "AAAA",
      RecordName: `${nameOf("IPv6")}.`,
      Content: "2001:DB8:0:0:0:0:0:1",
    },
    "record:alias": {
      Type: "CNAME",
      RecordName: nameOf("alias"),
      Content: "Target.Example.com.",
    },
    "record:mail": {
      Type: "MX",
      RecordName: nameOf("mail"),
      Content: "Mail.example.com.",
      Priority: 10,
    },
    "record:key": {
      Type: "TXT",
      RecordName: nameOf("key"),
      Content: '"v=DKIM1\\; p=abc"  "def"',
    },
    "record:words": {
      Type: "TXT",
      RecordName: nameOf("words"),
      Content: '"a" b "c"',
    },
    "record:issuer": {
      Type: "CAA",
      RecordName: nameOf("issuer"),
      Data: { flags: 0, tag: "issue", value: 'ca.example; a="b"' },
    },
    "record:sip": {
      Type: "SRV",
      RecordName: nameOf("_sip._tcp"),
      Data: { priority: 1, weight: 2, port: 5060, target: "Sip.example.com." },
    },
    "record:https": {
      Type: "HTTPS",
      RecordName: nameOf("https"),
      Data: {
        priority: 1,
        target: ".",
        value: 'alpn=h2 port=0443 ipv6hint="2001:DB8::1" key65333="a b;ü"',
      },
    },
    "record:certificate": {
      Type: "CERT",
      RecordName: nameOf("certificate"),
      Data: {
        type: 1,
        key_tag: 1,
        algorithm: 8,
        certificate: "\n\tAQID\n\tBAUG\n",
      },
    },
    "record:place": {
      Type: "LOC",
      RecordName: nameOf("place"),
      Data: {
        lat_degrees: 51,
        lat_minutes: 30,
        lat_seconds: 12.5,
        lat_direction: "N",
        long_degrees: 0,
        long_minutes: 7,
        long_seconds: 39,
        long_direction: "W",
        altitude: 10.1,
        size: 1,
        precision_horz: 10,
        precision_vert: 10,
      },
    },
  };

  function writeProject(all: Record<string, RecordConfig>) {
    const declarations = Object.entries(all).map(
      ([id, record]) =>
        `new dns.DNSRecord(${JSON.stringify(id)}, { config: ${JSON.stringify({ ZoneId: zoneId, ...record })} });`,
    );
    project.write(
      "infra/main.ts",
      `
      import { dns } from "@notation/cloudflare/resources";

      ${declarations.join("\n      ")}
      `,
    );
  }

  const find = async (label: string) =>
    (await recordsOfRun()).find((record) => record.name === nameOf(label));

  // Cleanups run in reverse order, so this check is registered first to run
  // last. `useProject` doesn't check the zone for leftovers.
  beforeAll(() => {
    project.onCleanup(async () => {
      const left = await recordsOfRun();
      if (left.length > 0) {
        throw new Error(
          `The run left these records: ${left.map(({ type, name, id }) => `${type} ${name} (${id})`).join(", ")}`,
        );
      }
    });
  });

  it("creates records of each kind", async () => {
    writeProject(config);
    await project.notation("deploy");

    expect(await recordsOfRun()).toHaveLength(Object.keys(config).length);
    expect(await find("web")).toMatchObject({
      type: "A",
      content: "192.0.2.1",
      ttl: 300,
      proxied: false,
      comment: "Web",
    });
    expect(await find("proxied")).toMatchObject({ ttl: 1, proxied: true });
  });

  it("changes nothing on the next deploy", async () => {
    const before = await recordsOfRun();

    const plan = await project.plan();
    await project.notation("deploy");

    expect(
      plan.nodes.filter(
        (node: { decision: string }) => node.decision !== "noop",
      ),
    ).toEqual([]);
    expect(await recordsOfRun()).toEqual(before);
  });

  it("updates a record in place, and resets the params that code no longer sets", async () => {
    const before = await find("web");
    config["record:web"] = {
      Type: "A",
      RecordName: nameOf("renamed"),
      Content: "192.0.2.2",
    };
    writeProject(config);
    await project.notation("deploy");

    expect(await find("web")).toBeUndefined();
    expect(await find("renamed")).toMatchObject({
      id: before!.id,
      content: "192.0.2.2",
      ttl: 1,
      comment: null,
    });
  });

  it("updates a record back that was changed outside notation, and creates a deleted one again", async () => {
    const [changed, deleted] = [await find("mail"), await find("alias")];
    await records("PATCH", `/${changed!.id}`, { priority: 20, comment: "x" });
    await records("DELETE", `/${deleted!.id}`);

    await project.notation("deploy");

    expect(await find("mail")).toMatchObject({
      id: changed!.id,
      priority: 10,
      comment: null,
    });
    expect((await find("alias"))!.id).not.toBe(deleted!.id);
  });

  it("replaces a record when its type changes", async () => {
    const before = await find("renamed");
    config["record:web"] = {
      Type: "CNAME",
      RecordName: nameOf("renamed"),
      Content: "target.example.com",
    };
    writeProject(config);
    await project.notation("deploy");

    const after = await find("renamed");
    expect(after).toMatchObject({
      type: "CNAME",
      content: "target.example.com",
    });
    expect(after!.id).not.toBe(before!.id);
  });

  it("fails for a record that exists already, and leaves that record", async () => {
    const body = { type: "TXT", name: nameOf("taken"), content: "x" };
    const existing = await records<CloudflareRecord>("POST", "", body);
    expect(existing.errors).toEqual([]);
    project.onCleanup(async () => {
      await records("DELETE", `/${existing.result.id}`);
    });

    writeProject({
      ...config,
      "record:taken": { Type: "TXT", RecordName: body.name, Content: "x" },
    });
    await expect(project.notation("deploy")).rejects.toThrow(
      "already has an identical TXT record",
    );
    expect(await find("taken")).toEqual(existing.result);
  });

  it("fails for a name without the zone's name, and leaves no record of it", async () => {
    const short = `short.${runPrefix}`;
    writeProject({
      ...config,
      "record:short": { Type: "TXT", RecordName: short, Content: "x" },
    });

    await expect(project.notation("deploy")).rejects.toThrow(
      `The name ${short} isn't in the Cloudflare zone`,
    );
    expect(await find("short")).toBeUndefined();
  });

  it("deletes its own records on destroy, and no other record", async () => {
    await project.notation("destroy");

    expect((await recordsOfRun()).map((record) => record.name)).toEqual([
      nameOf("taken"),
    ]);
  });
});
