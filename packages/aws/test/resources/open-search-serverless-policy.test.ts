import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  OpenSearchServerlessAccessPolicy,
  OpenSearchServerlessLifecyclePolicy,
  OpenSearchServerlessSecurityPolicy,
  type OpenSearchServerlessPolicyDocument,
} from "src/resources/opensearchserverless";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const PolicyName = "shop";
const kinds = {
  Access: {
    Class: OpenSearchServerlessAccessPolicy,
    Type: "data",
    document: [
      {
        Rules: [
          {
            ResourceType: "index",
            Resource: ["index/shop/*", "index/blog/*"],
            Permission: ["aoss:ReadDocument", "aoss:WriteDocument"],
          },
        ],
        Principal: ["arn:aws:iam::123456789012:role/shop"],
      },
    ],
  },
  Security: {
    Class: OpenSearchServerlessSecurityPolicy,
    Type: "network",
    document: [
      {
        Rules: [{ ResourceType: "collection", Resource: ["collection/shop"] }],
        SourceVPCEs: ["vpce-1", "vpce-2"],
      },
    ],
  },
  Lifecycle: {
    Class: OpenSearchServerlessLifecyclePolicy,
    Type: "retention",
    document: {
      Rules: [
        {
          ResourceType: "index",
          Resource: ["index/shop/*"],
          MinIndexRetention: "15d",
        },
      ],
    },
  },
} as const;

describe.each(["Access", "Security", "Lifecycle"] as const)(
  "the %s policy",
  (kind) => {
    const { Class, Type } = kinds[kind];
    const document = structuredClone(
      kinds[kind].document,
    ) as unknown as OpenSearchServerlessPolicyDocument;
    let live: Record<string, any> | undefined;
    let version: number;
    let failures: Record<string, Error[]>;
    let fake: ReturnType<typeof fakeDeploys>;
    /** Whether only the list returns the policy. */
    let readFails: boolean;

    const failing = (call: string) => {
      const error = failures[call]?.shift();
      if (error) throw error;
    };
    const found = () => {
      if (!live) throw awsError("ResourceNotFoundException", "None", 404);
      return live;
    };
    const isOurs = ({ type, name }: any) =>
      expect({ type, name }).toEqual({ type: Type, name: PolicyName });

    beforeEach(() => {
      live = undefined;
      version = 0;
      failures = {};
      readFails = false;
      fake = fakeDeploys(
        sdkClient("opensearchserverless", "OpenSearchServerlessClient"),
        [Class],
        {
          [`Create${kind}Policy`](input) {
            isOurs(input);
            if (live) throw awsError("ConflictException", "Exists", 409);
            live = {
              type: input.type,
              name: input.name,
              description: input.description,
              policy: JSON.parse(input.policy),
              policyVersion: `v${++version}`,
            };
            failing("Create");
          },
          [`Get${kind}Policy`](input) {
            isOurs(input);
            const detail = kind === "Access" ? "access" : "security";
            return { [`${detail}PolicyDetail`]: found() };
          },
          BatchGetLifecyclePolicy({ identifiers: [input] }) {
            isOurs(input);
            return live && !readFails
              ? { lifecyclePolicyDetails: [live] }
              : {
                  lifecyclePolicyErrorDetails: [
                    { ...input, errorCode: "SOMETHING" },
                  ],
                };
          },
          ListLifecyclePolicies: ({ nextToken }) =>
            nextToken
              ? { lifecyclePolicySummaries: live ? [live] : [] }
              : { lifecyclePolicySummaries: [], nextToken: "2" },
          [`Update${kind}Policy`](input) {
            isOurs(input);
            failing("Update");
            if (input.policyVersion !== found().policyVersion) {
              throw awsError("ConflictException", "Changed", 409);
            }
            Object.assign(live!, {
              description: input.description,
              policy: JSON.parse(input.policy),
              policyVersion: `v${++version}`,
            });
          },
          [`Delete${kind}Policy`](input) {
            isOurs(input);
            found();
            live = undefined;
          },
        },
      );
    });
    afterEach(() => fake.restore());

    const deploy = (
      config: {
        Policy?: OpenSearchServerlessPolicyDocument;
        Description?: string;
        PolicyName?: string;
      } = {},
    ) =>
      fake.deploy(() => {
        new (Class as any)("policy", {
          config: { Type, PolicyName, Policy: document, ...config },
        });
      });
    const calls = () =>
      fake
        .takeWrites()
        .map(([call]) => call)
        .filter((call) => !call.startsWith("BatchGet"));
    const other = JSON.parse(
      JSON.stringify(document).replaceAll("/shop", "/other"),
    );

    it("creates, updates and deletes a policy", async () => {
      await deploy();
      await deploy();
      expect(calls()).toEqual([`Create${kind}Policy`]);
      await deploy({ Policy: other, Description: "Shop" });
      expect(live).toMatchObject({ policy: other, description: "Shop" });
      expect(calls()).toEqual([`Update${kind}Policy`]);
      await fake.destroy();
      expect(live).toBeUndefined();
      await expect(fake.destroy()).resolves.toBeUndefined();
    });

    it("ignores the order of lists, and repairs every other change", async () => {
      await deploy();
      calls();
      const reversed = (value: any): any =>
        Array.isArray(value)
          ? value.map(reversed).reverse()
          : typeof value === "object"
            ? Object.fromEntries(
                Object.entries(value).map(([name, entry]) => [
                  name,
                  reversed(entry),
                ]),
              )
            : value;
      live!.policy = reversed(document);
      await deploy();
      expect(calls()).toEqual([]);

      // A member that config doesn't have can open a collection to everyone.
      const open = structuredClone(document);
      Object.assign(Array.isArray(open) ? open[0]! : open, {
        AllowFromPublic: true,
      });
      live!.policy = open;
      await deploy();
      expect(live!.policy).toEqual(document);
      expect(calls()).toEqual([`Update${kind}Policy`]);
    });

    it("keeps a description that someone else wrote", async () => {
      await deploy();
      live!.description = "By hand";
      calls();
      await deploy();
      expect(calls()).toEqual([]);
      await deploy({ Policy: other });
      expect(live).toMatchObject({ policy: other, description: "By hand" });
      await deploy({ Policy: other, Description: "" });
      expect(live!.description).toBe("");
    });

    it("refuses to remove the description", async () => {
      await deploy({ Description: "Shop" });
      calls();
      await expect(deploy()).rejects.toThrow("how to remove the description");
      expect(calls()).toEqual([]);
    });

    it("never takes over a policy that it didn't create", async () => {
      const theirs = { type: Type, name: PolicyName, policy: other };
      live = { ...theirs, policyVersion: "v0" };
      await expect(deploy()).rejects.toThrow("Refusing to take over");
      await fake.destroy();
      expect(live).toMatchObject(theirs);
      expect(calls()).toEqual([]);

      // Someone else creates it between the read and the create.
      live = undefined;
      failures.Create = [awsError("ConflictException", "Exists", 409)];
      await expect(deploy()).rejects.toThrow("Refusing to take over");
      await fake.destroy().catch(() => {});
      expect(live).toBeDefined();
    });

    it("doesn't overwrite a change that someone makes at the same time", async () => {
      await deploy();
      failures.Update = [awsError("ConflictException", "Changed", 409)];
      await expect(deploy({ Policy: other })).rejects.toThrow("Changed");
      await deploy({ Policy: other });
      expect(live!.policy).toEqual(other);
    });

    it("finishes an update whose answer was lost", async () => {
      await deploy();
      failures.Update = [awsError("InternalServerException", "Oops", 500)];
      await deploy({ Policy: other });
      expect(live!.policy).toEqual(other);
    });

    it("refuses another name, and a policy as text", async () => {
      await deploy();
      calls();
      await expect(deploy({ PolicyName: "other" })).rejects.toThrow();
      await expect(
        deploy({ Policy: JSON.stringify(document) as never }),
      ).rejects.toThrow("not as JSON text");
      expect(calls()).toEqual([]);
    });

    it.runIf(kind === "Lifecycle")(
      "doesn't take a policy for missing that it can't read",
      async () => {
        await deploy();
        calls();
        readFails = true;
        await expect(deploy()).rejects.toThrow("SOMETHING");
        expect(calls()).toEqual([]);
      },
    );
  },
);
