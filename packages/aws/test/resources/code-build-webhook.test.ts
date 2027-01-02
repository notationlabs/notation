import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CodeBuildManualWebhook,
  CodeBuildWebhook,
} from "src/resources/codebuild";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";
import { secretStore } from "./secret-store";

const PAYLOAD_URL = "https://codebuild.example.com/webhooks?t=url-token";

let project: { name: string; webhook?: Record<string, any> } | undefined;
let secrets: number;
/** The statuses that the next reads return. `GONE` deletes the webhook. */
let statuses: string[];
let failures: Record<string, Error[]>;
let store: ReturnType<typeof secretStore>;
let fake: ReturnType<typeof fakeDeploys>;

const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const push = { type: "EVENT", pattern: "PUSH" } as const;
const main = { type: "HEAD_REF", pattern: "^refs/heads/main$" } as const;
const secret = () => `webhook-secret-${secrets}`;

beforeEach(() => {
  project = { name: "shop" };
  secrets = 1;
  statuses = [];
  failures = {};
  store = secretStore();
  fake = fakeDeploys(
    sdkClient("codebuild", "CodeBuildClient"),
    [CodeBuildManualWebhook, CodeBuildWebhook, store.Store],
    {
      BatchGetProjects() {
        const status = statuses.shift();
        if (status === "GONE") delete project?.webhook;
        if (!project) return { projects: [], projectsNotFound: ["shop"] };
        const { webhook } = project;
        return {
          projects: [
            { ...project, webhook: webhook && { ...webhook, status } },
          ],
        };
      },
      CreateWebhook({ projectName, ...settings }) {
        failing("CreateWebhook");
        project!.webhook = {
          ...settings,
          url: "https://api.github.com/repos/shop/hooks/1",
          payloadUrl: PAYLOAD_URL,
          secret: secret(),
        };
        statuses = ["CREATING", "ACTIVE"];
        failing("CreateWebhook:reply");
        return { webhook: project!.webhook };
      },
      // Forgets the settings that the request leaves out, which AWS may do.
      UpdateWebhook({ projectName, rotateSecret, ...settings }) {
        failing("UpdateWebhook");
        if (rotateSecret) secrets++;
        const { url, payloadUrl, manualCreation } = project!.webhook!;
        project!.webhook = {
          ...settings,
          manualCreation,
          url,
          payloadUrl,
          secret: secret(),
        };
        return { webhook: project!.webhook };
      },
      DeleteWebhook() {
        if (!project?.webhook) {
          throw awsError("ResourceNotFoundException");
        }
        statuses = ["DELETING", "DELETING", "GONE"];
      },
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);
const written = async () =>
  JSON.stringify([await fake.runtime.state.values(), fake.events]);

type Config = Partial<
  NonNullable<ConstructorParameters<typeof CodeBuildWebhook>[1]>["config"]
>;

describe("CodeBuildWebhook", () => {
  const deploy = (config: Config = { FilterGroups: [[push, main]] }) =>
    fake.deploy(() => {
      new CodeBuildWebhook("hook", {
        config: { ProjectName: "shop", ...config },
      });
    });

  it("creates a webhook once, and waits until it is deleted", async () => {
    await deploy();
    expect(fake.takeWrites()).toEqual([
      ["CreateWebhook", { projectName: "shop", filterGroups: [[push, main]] }],
    ]);
    // The order of the filters and groups has no meaning.
    project!.webhook!.filterGroups = [
      [main, { ...push, excludeMatchedPattern: false }],
    ];
    await deploy();
    expect(calls()).toEqual([]);
    expect(await written()).not.toContain(secret());
    expect(await written()).not.toContain("url-token");
    await fake.destroy();
    expect(calls()).toEqual(["DeleteWebhook"]);
    expect(project!.webhook).toBeUndefined();
  });

  it("doesn't take over a webhook, also after a lost answer", async () => {
    project!.webhook = { url: "https://example.com" };
    await expect(deploy()).rejects.toThrow("Refusing to take over");
    await fake.destroy();
    expect(calls()).toEqual([]);

    delete project!.webhook;
    failures.CreateWebhook = [awsError("ResourceAlreadyExistsException")];
    await expect(deploy()).rejects.toThrow("Refusing to take over");
    calls();

    failures["CreateWebhook:reply"] = [
      Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }),
    ];
    await expect(deploy()).rejects.toThrow();
    await expect(deploy()).rejects.toThrow();
    await fake.destroy().catch(() => {});
    expect(calls()).toEqual(["CreateWebhook"]);
  });

  it("keeps the live settings that config doesn't set", async () => {
    await deploy({ FilterGroups: [[push]] });
    calls();
    project!.webhook!.buildType = "BUILD_BATCH";
    await deploy({ FilterGroups: [[push, main]] });
    expect(fake.takeWrites()).toEqual([
      [
        "UpdateWebhook",
        {
          projectName: "shop",
          filterGroups: [[push, main]],
          buildType: "BUILD_BATCH",
        },
      ],
    ]);
  });

  it("keeps the approver roles that someone else chose", async () => {
    const policy = (
      requiresCommentApproval: "ALL_PULL_REQUESTS" | "FORK_PULL_REQUESTS",
    ) => ({ PullRequestBuildPolicy: { requiresCommentApproval } });
    await deploy(policy("ALL_PULL_REQUESTS"));
    const approverRoles = ["GITHUB_ADMIN"];
    project!.webhook!.pullRequestBuildPolicy.approverRoles = approverRoles;
    await deploy(policy("FORK_PULL_REQUESTS"));
    expect(project!.webhook!.pullRequestBuildPolicy).toEqual({
      requiresCommentApproval: "FORK_PULL_REQUESTS",
      approverRoles,
    });
    // The roles apply only while a build can need an approval.
    await deploy({
      PullRequestBuildPolicy: { requiresCommentApproval: "DISABLED" },
    });
    expect(project!.webhook!.pullRequestBuildPolicy).toEqual({
      requiresCommentApproval: "DISABLED",
    });
  });

  it("restores a filter that was changed or removed in AWS", async () => {
    await deploy();
    calls();
    project!.webhook!.filterGroups = [[push]];
    await deploy();
    delete project!.webhook!.filterGroups;
    await deploy();
    expect(calls()).toEqual(["UpdateWebhook", "UpdateWebhook"]);
    expect(project!.webhook!.filterGroups).toEqual([[push, main]]);
    await deploy();
    expect(calls()).toEqual([]);
  });

  it("clears a branch filter, and refuses to remove other settings", async () => {
    await deploy({ BranchFilter: "main", BuildType: "BUILD" });
    calls();
    await deploy({ BuildType: "BUILD" });
    expect(fake.takeWrites()).toEqual([
      [
        "UpdateWebhook",
        { projectName: "shop", branchFilter: "", buildType: "BUILD" },
      ],
    ]);
    await expect(deploy({})).rejects.toThrow("how to remove BuildType");
    const policy = {
      requiresCommentApproval: "ALL_PULL_REQUESTS",
      approverRoles: ["GITHUB_ADMIN"],
    } as const;
    await deploy({
      BuildType: "BUILD",
      PullRequestBuildPolicy: policy as any,
    });
    calls();
    await expect(
      deploy({
        BuildType: "BUILD",
        PullRequestBuildPolicy: { requiresCommentApproval: "DISABLED" },
      }),
    ).rejects.toThrow("PullRequestBuildPolicy.approverRoles");
    expect(calls()).toEqual([]);
  });

  it("reports a webhook that failed, and makes it again once it is gone", async () => {
    await deploy();
    statuses = ["CREATE_FAILED"];
    project!.webhook!.statusMessage = "No access to the repository";
    await expect(deploy()).rejects.toThrow("No access to the repository");
    calls();
    delete project!.webhook;
    await deploy();
    expect(calls()).toEqual(["CreateWebhook"]);
  });

  it("counts a webhook as gone with its project", async () => {
    await deploy();
    calls();
    project = undefined;
    await fake.destroy();
    expect(calls()).toEqual([]);
  });

  it("refuses a group without an event", async () => {
    await expect(deploy({ FilterGroups: [[main]] })).rejects.toThrow(
      "Expected an EVENT filter",
    );
  });
});

describe("CodeBuildManualWebhook", () => {
  const deploy = (names: string[], config: Config = {}) =>
    fake.deploy(() => {
      const hook = new CodeBuildManualWebhook("hook", {
        config: { ProjectName: "shop", ...config },
      });
      for (const Name of names) {
        new store.Store(Name, {
          config: {
            Name,
            Value: Name.startsWith("url")
              ? hook.credentials.PayloadUrl
              : hook.credentials.Secret,
          },
        });
      }
    });

  it("gives its URL and secret to others, and writes them nowhere", async () => {
    await deploy(["url", "secret"]);
    await deploy(["url", "secret"]);
    expect(store.received.sort()).toEqual([PAYLOAD_URL, "webhook-secret-1"]);
    expect(fake.takeWrites()).toEqual([
      ["CreateWebhook", { projectName: "shop", manualCreation: true }],
    ]);
    expect(await written()).toContain("shop");
    expect(await written()).not.toContain("webhook-secret");
    expect(await written()).not.toContain("url-token");
  });

  // Deploy holds the first values while this process runs, so this calls the
  // functions that a later deploy uses.
  it("reads the URL again, and keeps the filters with a new secret", async () => {
    await deploy([], { FilterGroups: [[push, main]] });
    calls();
    project!.webhook!.buildType = "BUILD_BATCH";
    const key = { ProjectName: "shop" };
    const { rotate } = new CodeBuildManualWebhook("hook", { config: key });
    expect(await rotate!.PayloadUrl!(key, {} as any)).toBe(PAYLOAD_URL);
    expect(calls()).toEqual([]);
    expect(await rotate!.Secret!(key, {} as any)).toBe("webhook-secret-2");
    expect(fake.takeWrites()).toEqual([
      [
        "UpdateWebhook",
        {
          projectName: "shop",
          filterGroups: [[push, main]],
          buildType: "BUILD_BATCH",
          rotateSecret: true,
        },
      ],
    ]);
    delete project!.webhook!.payloadUrl;
    await expect(rotate!.PayloadUrl!(key, {} as any)).rejects.toThrow(
      "didn't return the payload URL",
    );
  });
});
