import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, expect, it } from "vitest";
import {
  SystemsManagerDocument,
  type SystemsManagerDocumentInstance,
} from "src/resources/ssm";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

// The fake keeps the versions of one document. Systems Manager answers with the
// status 400 to errors that the blueprint records with others.

const Name = "shop-restart";
type Version = Record<string, any>;
let versions: Version[];
let defaultVersion: string;
let tags: Record<string, string>;
let associations: { Name: string; AssociationId: string }[];
/** The states that the next reads return before `Status`. */
let states: string[];
let failures: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};

function select({ DocumentVersion, VersionName }: any): Version {
  if (versions.length === 0) throw awsError("InvalidDocument");
  const number =
    DocumentVersion === "$LATEST"
      ? String(versions.length)
      : !DocumentVersion || DocumentVersion === "$DEFAULT"
        ? defaultVersion
        : DocumentVersion;
  const found = versions.find((version) =>
    VersionName
      ? version.VersionName === VersionName
      : version.DocumentVersion === number,
  );
  if (!found) throw awsError("InvalidDocumentVersion");
  return found;
}

function add({ Tags: _, Attachments, ...input }: any) {
  versions.push({
    DocumentFormat: "JSON",
    Status: "Active",
    ...input,
    DocumentVersion: String(versions.length + 1),
    AttachmentsInformation: Attachments ?? [],
  });
}

beforeEach(() => {
  versions = [];
  defaultVersion = "1";
  tags = {};
  associations = [];
  states = [];
  failures = {};
  fake = fakeDeploys(sdkClient("ssm", "SSMClient"), [SystemsManagerDocument], {
    DescribeDocument(input) {
      const { Content: _, ...version } = select(input);
      return {
        Document: {
          ...version,
          Status: states.shift() ?? version.Status,
          DefaultVersion: defaultVersion,
          LatestVersion: String(versions.length),
        },
      };
    },
    GetDocument(input) {
      const { Content, DocumentFormat } = select(input);
      // AWS can return a JSON document in another form.
      return {
        Content:
          DocumentFormat === "JSON"
            ? JSON.stringify(JSON.parse(Content), null, 4)
            : Content,
      };
    },
    CreateDocument(input) {
      if (versions.length) throw awsError("DocumentAlreadyExists");
      add(input);
      for (const { Key, Value } of input.Tags ?? []) tags[Key] = Value;
      failing("CreateDocument");
      return { DocumentDescription: { Name } };
    },
    UpdateDocument(input) {
      failing("UpdateDocument");
      const latest = versions.at(-1)!;
      expect(input.DocumentVersion).toBe(latest.DocumentVersion);
      if (latest.Content === input.Content) {
        throw awsError("DuplicateDocumentContent");
      }
      add(input);
      return {
        DocumentDescription: { DocumentVersion: String(versions.length) },
      };
    },
    UpdateDocumentDefaultVersion({ DocumentVersion }) {
      failing("UpdateDocumentDefaultVersion");
      defaultVersion = DocumentVersion;
    },
    DeleteDocument() {
      failing("DeleteDocument");
      versions = [];
    },
    ListAssociations: () => ({ Associations: associations }),
    ListTagsForResource: () => ({
      TagList: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })),
    }),
    AddTagsToResource({ Tags }) {
      for (const { Key, Value } of Tags) tags[Key] = Value;
    },
    RemoveTagsFromResource({ TagKeys }) {
      for (const key of TagKeys) delete tags[key];
    },
  });
});

afterEach(() => fake.restore());

type Config = Omit<
  NonNullable<
    ConstructorParameters<typeof SystemsManagerDocument>[1]
  >["config"],
  "ContentFile"
> & { Content: string };

const folder = mkdtempSync(join(tmpdir(), "ssm-document-"));
const ContentFile = join(folder, "document");
afterAll(() => rmSync(folder, { recursive: true }));

const content = (description: string) =>
  JSON.stringify({ schemaVersion: "2.2", description, mainSteps: [] });
const base: Config = {
  Name,
  DocumentType: "Command",
  Content: content("one"),
};
/** Writes `Content` to the file that config names. */
const deploy = (changes: Partial<Config> = {}) => {
  const { Content, ...config } = { ...base, ...changes };
  writeFileSync(ContentFile, Content);
  return fake.deploy(
    () =>
      new SystemsManagerDocument("doc", {
        config: { ...config, ContentFile },
      }) as SystemsManagerDocumentInstance,
  );
};
const calls = () => fake.takeWrites().map(([call]) => call);
const record = async () => (await fake.runtime.state.values())[0]!;

it("waits for a new document, keeps its content out of state, and settles", async () => {
  states = ["Creating", "Creating"];
  await deploy({ Tags: { team: "shop" } });
  expect(calls()).toEqual(["CreateDocument"]);
  const saved = JSON.stringify(await record());
  expect(saved).not.toContain("mainSteps");
  expect(saved).toContain("ContentSha256");
  expect(JSON.stringify(fake.events)).not.toContain("mainSteps");

  // AWS returns the JSON in another form, which isn't a change.
  await deploy({ Tags: { team: "shop" } });
  expect(calls()).toEqual([]);
});

it("makes a new version the default one once it is active", async () => {
  await deploy();
  calls();
  states = ["Active", "Active", "Active", "Creating", "Creating"];
  await deploy({ Content: content("two") });
  expect(calls()).toEqual(["UpdateDocument", "UpdateDocumentDefaultVersion"]);
  expect(defaultVersion).toBe("2");
  expect((await record()).output).toMatchObject({
    DefaultVersion: "2",
    LatestVersion: "2",
  });
});

it("uses the version that an interrupted update made", async () => {
  await deploy();
  failures.UpdateDocumentDefaultVersion = [awsError("AccessDenied")];
  await expect(deploy({ Content: content("two") })).rejects.toThrow(
    "AccessDenied",
  );
  calls();

  await deploy({ Content: content("two") });
  expect(calls()).toEqual(["UpdateDocumentDefaultVersion"]);
  expect(defaultVersion).toBe("2");
});

it("goes on after a rate limit without another version", async () => {
  await deploy();
  failures.UpdateDocumentDefaultVersion = [awsError("TooManyUpdates")];
  await deploy({ Content: content("two") });
  expect(versions).toHaveLength(2);
  expect(defaultVersion).toBe("2");
});

it("keeps the default version when a new one fails", async () => {
  await deploy();
  failures.UpdateDocumentDefaultVersion = [awsError("AccessDenied")];
  await expect(deploy({ Content: content("two") })).rejects.toThrow();
  versions[1]!.Status = "Failed";
  versions[1]!.StatusInformation = "no such plugin";
  await expect(deploy({ Content: content("two") })).rejects.toThrow(
    "no such plugin",
  );
  expect(defaultVersion).toBe("1");
});

it("goes back to a named version, and refuses to use its name again", async () => {
  await deploy({ VersionName: "a" });
  await deploy({ VersionName: "b", Content: content("two") });
  calls();
  await deploy({ VersionName: "a" });
  expect(calls()).toEqual(["UpdateDocumentDefaultVersion"]);
  expect(defaultVersion).toBe("1");

  await expect(
    deploy({ VersionName: "b", Content: content("three") }),
  ).rejects.toThrow("Version 2 of the document shop-restart already has");
  expect(calls()).toEqual([]);
});

it("restores the default version that someone else changed", async () => {
  await deploy();
  versions.push({
    ...versions[0],
    DocumentVersion: "2",
    Content: content("theirs"),
  });
  // A version that isn't the default one doesn't run.
  await deploy();
  calls();
  defaultVersion = "2";
  await deploy();
  expect(calls()).toEqual(["UpdateDocument", "UpdateDocumentDefaultVersion"]);
  expect(JSON.parse(versions[2]!.Content).description).toBe("one");
});

it("sends back the settings that someone else set", async () => {
  await deploy();
  versions[0]!.TargetType = "/AWS::EC2::Instance";
  versions[0]!.DisplayName = "Restart";
  await deploy({ Content: content("two"), DisplayName: "Shop" });
  expect(versions[1]).toMatchObject({
    TargetType: "/AWS::EC2::Instance",
    DisplayName: "Shop",
  });
});

it("refuses a new version that could lose attachments", async () => {
  await deploy();
  versions[0]!.AttachmentsInformation = [{ Name: "tool.zip" }];
  await expect(deploy({ Content: content("two") })).rejects.toThrow(
    "has attachments that your code doesn't have",
  );
  expect(versions).toHaveLength(1);
});

it("explains a version that changes too little", async () => {
  await deploy();
  await expect(deploy({ TargetType: "/" })).rejects.toThrow(
    "Change something in the file",
  );
});

it("refuses to remove a setting or to replace the document", async () => {
  await deploy({ TargetType: "/" });
  calls();
  await expect(deploy()).rejects.toThrow("leaves out TargetType");
  await expect(
    deploy({ TargetType: "/", DocumentType: "Automation" }),
  ).rejects.toThrow("AWS can't change DocumentType");
  await expect(deploy({ TargetType: "/", Name: "shop-other" })).rejects.toThrow(
    "AWS can't change Name",
  );
  expect(calls()).toEqual([]);
});

it("changes only the tags", async () => {
  await deploy({ Tags: { team: "shop", old: "1" } });
  calls();
  await deploy({ Tags: { team: "web" } });
  expect(calls()).toEqual(["RemoveTagsFromResource", "AddTagsToResource"]);
  expect(tags).toEqual({ team: "web" });
});

it("never takes over or deletes a document that exists", async () => {
  add(base);
  await expect(deploy()).rejects.toThrow("already exists");
  await fake.destroy().catch(() => {});
  expect(calls()).toEqual([]);
  expect(versions).toHaveLength(1);
});

it("doesn't take over a document after a lost answer", async () => {
  failures.CreateDocument = [
    Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }),
  ];
  await expect(deploy()).rejects.toThrow();
  await expect(deploy()).rejects.toThrow("already exists");
  await expect(fake.destroy()).rejects.toThrow("Cannot confirm");
  expect(versions).toHaveLength(1);
});

it("deletes every version", async () => {
  await deploy();
  await deploy({ Content: content("two") });
  calls();
  await fake.destroy();
  expect(calls()).toEqual(["DeleteDocument"]);
  expect(versions).toEqual([]);
  expect(await fake.runtime.state.values()).toEqual([]);
});

it("doesn't delete a document with an association", async () => {
  await deploy();
  calls();
  associations = [{ Name, AssociationId: "theirs" }];
  await expect(fake.destroy()).rejects.toThrow("still has the association");
  expect(calls()).toEqual([]);
  associations = [];
  failures.DeleteDocument = [awsError("InvalidDocumentOperation", "Shared")];
  await expect(fake.destroy()).rejects.toThrow("Stop sharing the document");
  expect(versions).toHaveLength(1);
});

it("compares a YAML document as text", async () => {
  const yaml: Partial<Config> = {
    DocumentFormat: "YAML",
    Content: "schemaVersion: '2.2'\r\nmainSteps: []\r\n",
  };
  await deploy(yaml);
  versions[0]!.Content = "schemaVersion: '2.2'\nmainSteps: []";
  calls();
  await deploy(yaml);
  expect(calls()).toEqual([]);
});

it("refuses a file that is too large", async () => {
  await expect(deploy({ Content: "x".repeat(65_537) })).rejects.toThrow(
    "has 65537 bytes",
  );
  expect(calls()).toEqual([]);
});
