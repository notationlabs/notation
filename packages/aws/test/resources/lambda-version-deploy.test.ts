import crypto from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { fs } from "@notation/std/resources";
import {
  LambdaFunction,
  LambdaLayerVersion,
  LambdaVersion,
} from "src/resources/lambda";
import { refusal, useFakeAws } from "../fake-aws";

const require = createRequire(import.meta.url);
const { LambdaClient } = createRequire(
  require.resolve("@notation/blueprints-aws-lambda"),
)("@aws-sdk/client-lambda");

const arn = "arn:aws:lambda:us-west-2:123456789012";
const DOWNLOAD = "https://layers.example.com/?X-Amz-Security-Token=secret";

/** The function: a new `code` can be published once. */
let shop: {
  code: string;
  revision: number;
  versions: { Version: string; code: string; State: string }[];
  next: number;
  aliased: string[];
};
// Lambda never uses a number again, and the module remembers what it published.
let first = 1;
let layers: Map<number, any>;
let nextLayer: number;
let afterwards: Record<string, () => void>;

const missing = () => refusal("ResourceNotFoundException", 404);
const publish = () => {
  const latest = shop.versions.at(-1);
  if (latest?.code === shop.code) return latest;
  const version = {
    Version: String(shop.next++),
    code: shop.code,
    State: "Active",
  };
  shop.versions.push(version);
  shop.revision++;
  return version;
};
const describeVersion = ({ Version, code, State }: any) => ({
  FunctionName: "shop",
  FunctionArn: `${arn}:function:shop:${Version}`,
  Version,
  State,
  CodeSha256: code,
  Environment: { Variables: { TOKEN: "from-the-function" } },
});

const answers: Record<string, (input: any) => unknown> = {
  GetFunctionConfiguration({ Qualifier }) {
    if (!Qualifier) {
      return {
        State: "Active",
        LastUpdateStatus: "Successful",
        RevisionId: String(shop.revision),
      };
    }
    const found = shop.versions.find((entry) => entry.Version === Qualifier);
    if (!found) throw missing();
    return describeVersion(found);
  },
  // One version on each page, after $LATEST.
  ListVersionsByFunction({ Marker = "0" }) {
    const all = [{ Version: "$LATEST" }, ...shop.versions];
    const next = Number(Marker) + 1;
    return {
      Versions: all.slice(next - 1, next).map(describeVersion),
      ...(next < all.length && { NextMarker: String(next) }),
    };
  },
  PublishVersion({ RevisionId }) {
    if (RevisionId !== String(shop.revision)) {
      throw refusal(
        "PreconditionFailedException",
        412,
        "The Revision Id provided does not match the latest Revision Id. Call the GetFunction/GetAlias API to retrieve the latest Revision Id",
      );
    }
    return describeVersion(publish());
  },
  DeleteFunction({ Qualifier }) {
    if (!Qualifier) throw new Error("This would delete the function");
    if (shop.aliased.includes(Qualifier)) {
      throw refusal(
        "ResourceConflictException",
        409,
        "Unable to delete version because the following aliases reference it: [live]",
      );
    }
    shop.versions = shop.versions.filter(
      ({ Version }) => Version !== Qualifier,
    );
  },
  PublishLayerVersion({ LayerName, Content }) {
    const Version = nextLayer++;
    const layer = {
      Version,
      LayerArn: `${arn}:layer:${LayerName}`,
      LayerVersionArn: `${arn}:layer:${LayerName}:${Version}`,
      Content: {
        Location: DOWNLOAD,
        CodeSha256: Content.ZipFile
          ? crypto.createHash("sha256").update(Content.ZipFile).digest("base64")
          : Content.S3Key,
      },
    };
    layers.set(Version, layer);
    return layer;
  },
  GetLayerVersion({ VersionNumber }) {
    const found = layers.get(VersionNumber);
    if (!found) throw missing();
    return found;
  },
  DeleteLayerVersion({ VersionNumber }) {
    layers.delete(VersionNumber);
  },
};

const aws = useFakeAws({
  client: LambdaClient,
  classes: [LambdaFunction, LambdaLayerVersion, LambdaVersion, fs.File],
  answers: new Proxy(answers, {
    get: (target, name: string) =>
      target[name] &&
      ((input: any) => {
        const answer = target[name]!(input);
        afterwards[name]?.();
        return answer;
      }),
  }),
});

beforeEach(() => {
  first += 10;
  shop = { code: "one", revision: 1, versions: [], next: first, aliased: [] };
  layers = new Map();
  nextLayer = 1;
  afterwards = {};
});

const state = () =>
  readdirSync(aws.dir)
    .map((file) => readFileSync(join(aws.dir, file), "latin1"))
    .join("\n") + JSON.stringify(aws.events);

describe("LambdaVersion", () => {
  const deploy = (ids: string[], Description?: string) =>
    aws.deploy(() => {
      for (const id of ids) {
        new LambdaVersion(id, {
          config: { FunctionName: "shop", ...(Description && { Description }) },
        });
      }
    });
  const numbers = () => shop.versions.map(({ Version }) => Version);

  it("publishes once, and never again when the function changes", async () => {
    await deploy(["v1"]);
    shop.code = "two";
    await deploy(["v1"]);
    expect(shop.versions.map(({ code }) => code)).toEqual(["one"]);
    await deploy(["v1", "v2"]);
    expect(numbers()).toEqual([String(first), String(first + 1)]);
    await deploy(["v2"]);
    expect(numbers()).toEqual([String(first + 1)]);
    await aws.destroy();
    expect(numbers()).toEqual([]);
    for (const [name, input] of aws.calls) {
      if (name === "DeleteFunction") expect(input.Qualifier).toMatch(/^\d+$/);
    }
    expect(state()).not.toContain("from-the-function");
  });

  it("doesn't take over or delete a version that exists", async () => {
    publish();
    await expect(deploy(["v1"])).rejects.toThrow(
      `already published as version ${first}`,
    );
    await aws.destroy();
    expect(numbers()).toEqual([String(first)]);
    expect(aws.writes()).not.toContain("DeleteFunction");
  });

  it("gives one version to only one of two resources", async () => {
    await expect(deploy(["a", "b"])).rejects.toThrow("already published");
    await aws.destroy();
    // Destroy deletes the version of the resource that made it.
    expect(numbers()).toEqual([]);
    expect(shop.next).toBe(first + 1);
  });

  it("doesn't take over a version that someone publishes meanwhile", async () => {
    afterwards.ListVersionsByFunction = () => {
      if (shop.versions.length === 0) publish();
    };
    await expect(deploy(["v1"])).rejects.toThrow("already published");
    await aws.destroy();
    expect(numbers()).toEqual([String(first)]);
  });

  it("doesn't take over the version of an interrupted create", async () => {
    afterwards.PublishVersion = () => {
      throw refusal("ServiceException", 500);
    };
    await expect(deploy(["v1"])).rejects.toThrow();
    afterwards = {};
    await expect(deploy(["v1"])).rejects.toThrow(
      "If an earlier deploy was interrupted",
    );
    expect(numbers()).toEqual([String(first)]);
  });

  it("refuses a change that would replace the version", async () => {
    await deploy(["v1"]);
    await expect(deploy(["v1"], "Spring release")).rejects.toThrow(
      "Declare another LambdaVersion",
    );
    expect(numbers()).toEqual([String(first)]);
  });

  it("says why Lambda keeps a version that an alias uses", async () => {
    await deploy(["v1"]);
    shop.aliased = [String(first)];
    await expect(aws.destroy()).rejects.toThrow("Point each alias");
    expect(numbers()).toEqual([String(first)]);
  });

  it("reports a version that can't start", async () => {
    await deploy(["v1"]);
    shop.versions[0]!.State = "Failed";
    await expect(deploy(["v1"])).rejects.toThrow("initialization failed");
    await aws.destroy();
    expect(numbers()).toEqual([]);
  });

  it.each(["", "$LATEST", "live", undefined])(
    "never sends the delete of %j, which isn't a version",
    async (Version) => {
      const version = new LambdaVersion("v1", {
        config: { FunctionName: "shop" },
      });
      await expect(
        version.delete({ FunctionName: "shop", Version } as any, {} as any),
      ).rejects.toThrow("Expected the number of a version");
      expect(aws.calls).toEqual([]);
    },
  );
});

describe("LambdaLayerVersion", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof LambdaLayerVersion>[1]
  >["config"];
  const archive = () => join(aws.dir, "layer.zip");
  const deploy = (config: Partial<Config> = {}) =>
    aws.deploy(() => {
      const zipFile = new fs.File("archive", {
        config: { filePath: archive() },
      });
      new LambdaLayerVersion("layer", {
        config: { LayerName: "shop", ...config },
        ...(!config.Content && { dependencies: { zipFile } }),
      });
    });

  it("publishes new content before it deletes the old version", async () => {
    writeFileSync(archive(), "first");
    await deploy();
    await deploy();
    expect(aws.writes()).toEqual(["PublishLayerVersion"]);
    expect(aws.calls[0]![1]).toMatchObject({
      LayerName: "shop",
      Content: { ZipFile: Buffer.from("first") },
    });
    aws.calls = [];
    writeFileSync(archive(), "second");
    await deploy();
    expect(aws.writes()).toEqual(["PublishLayerVersion", "DeleteLayerVersion"]);
    expect([...layers.keys()]).toEqual([2]);
    // The link to download the archive carries credentials.
    expect(state()).not.toContain(DOWNLOAD);
    await aws.destroy();
    expect(layers.size).toBe(0);
  });

  it("publishes an archive in S3 again for another object version", async () => {
    writeFileSync(archive(), "unused");
    const content = { S3Bucket: "shop", S3Key: "layer.zip" };
    await deploy({ Content: { ...content, S3ObjectVersion: "a" } });
    await deploy({ Content: { ...content, S3ObjectVersion: "b" } });
    expect([...layers.keys()]).toEqual([2]);
    expect(aws.calls.at(0)![1].Content).toEqual({
      ...content,
      S3ObjectVersion: "a",
    });
  });

  it("keeps the old version when Lambda refuses the new one", async () => {
    writeFileSync(archive(), "first");
    await deploy();
    afterwards.PublishLayerVersion = () => {
      layers.delete(--nextLayer);
      throw refusal("InvalidParameterValueException");
    };
    await expect(deploy({ Description: "New" })).rejects.toThrow("Invalid");
    expect([...layers.keys()]).toEqual([1]);
  });

  it("needs one archive", async () => {
    await expect(
      aws.deploy(() => {
        new LambdaLayerVersion("layer", { config: { LayerName: "shop" } });
      }),
    ).rejects.toThrow("needs one archive");
    await expect(
      aws.deploy(() => {
        new LambdaLayerVersion("layer", {
          config: {
            LayerName: "shop",
            Content: { S3Bucket: "shop", S3Key: "layer.zip" },
          },
          dependencies: {
            zipFile: new fs.File("archive", {
              config: { filePath: "package.json" },
            }),
          },
        });
      }),
    ).rejects.toThrow("needs one archive");
    expect(aws.writes()).toEqual([]);
  });
});
