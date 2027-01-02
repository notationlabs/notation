import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sources } from "@notation/std/resources";
import {
  SecretsManagerRotation,
  SecretsManagerSecretVersion,
} from "src/resources/secrets-manager";
import { refusal, useFakeAws } from "../fake-aws";

const require = createRequire(import.meta.url);
const { SecretsManagerClient } = createRequire(
  require.resolve("@notation/blueprints-aws-secrets-manager"),
)("@aws-sdk/client-secrets-manager");

const SecretARN =
  "arn:aws:secretsmanager:us-west-2:123456789012:secret:shop-a1b2c3";
const RotationLambdaARN =
  "arn:aws:lambda:us-west-2:123456789012:function:rotate";

type Secret = {
  values: Map<string, string>;
  labels: Record<string, string>;
  rotation: Record<string, any>;
  DeletedDate?: Date;
};
let secret: Secret | undefined;
let afterPut: () => void;
let afterRotate: () => void;

const lostReply = () => refusal("TimeoutError", 500, "socket hang up");
const existing = () => {
  if (!secret) throw refusal("ResourceNotFoundException");
  return secret;
};
/** Stores a value as AWS does without labels in the request. */
const store = (id: string, value: string) => {
  const { values, labels } = existing();
  if (values.has(id)) {
    if (values.get(id) !== value) throw refusal("ResourceExistsException");
    return;
  }
  values.set(id, value);
  if (labels.AWSCURRENT) labels.AWSPREVIOUS = labels.AWSCURRENT;
  labels.AWSCURRENT = id;
};

const aws = useFakeAws({
  client: SecretsManagerClient,
  classes: [SecretsManagerRotation, SecretsManagerSecretVersion],
  answers: {
    DescribeSecret() {
      const { labels, rotation, DeletedDate } = existing();
      const VersionIdsToStages: Record<string, string[]> = {};
      for (const [label, id] of Object.entries(labels)) {
        (VersionIdsToStages[id] ??= []).push(label);
      }
      return {
        ARN: SecretARN,
        Name: "shop",
        DeletedDate,
        VersionIdsToStages,
        ...rotation,
      };
    },
    PutSecretValue({ ClientRequestToken, SecretString }) {
      expect(ClientRequestToken.length).toBeGreaterThanOrEqual(32);
      expect(ClientRequestToken.length).toBeLessThanOrEqual(64);
      store(ClientRequestToken, SecretString);
      afterPut();
    },
    RotateSecret({ RotationLambdaARN, RotationRules, RotateImmediately }) {
      expect(RotateImmediately).toBe(false);
      existing().rotation = {
        RotationEnabled: true,
        RotationLambdaARN,
        // AWS adds the days that it calculates from an expression.
        RotationRules: { AutomaticallyAfterDays: 30, ...RotationRules },
      };
      afterRotate();
    },
    CancelRotateSecret() {
      existing().rotation.RotationEnabled = false;
    },
  },
});

beforeEach(() => {
  secret = { values: new Map(), labels: {}, rotation: {} };
  afterPut = () => {};
  afterRotate = () => {};
});

const takeWrites = () => {
  const writes = aws.writes();
  aws.calls.length = 0;
  return writes;
};
const current = () => secret!.values.get(secret!.labels.AWSCURRENT!);

describe("SecretsManagerSecretVersion", () => {
  const FIRST = "first-secret-value";
  const SECOND = "second-secret-value";
  const deploy = (value: string, version = value.length.toString()) => {
    vi.stubEnv("SHOP_SECRET", value);
    return aws.deploy(() => {
      const source = new sources.Env("value", {
        config: { key: "SHOP_SECRET", version },
      });
      new SecretsManagerSecretVersion("value", {
        config: { SecretARN, SecretString: source.credentials.value },
      });
    });
  };

  it("stores new values, and keeps them out of state and output", async () => {
    await deploy(FIRST);
    expect(current()).toBe(FIRST);
    takeWrites();
    await deploy(FIRST);
    expect(takeWrites()).toEqual([]);
    await deploy(SECOND);
    expect(current()).toBe(SECOND);
    expect(secret!.values.get(secret!.labels.AWSPREVIOUS!)).toBe(FIRST);

    const stored = readdirSync(aws.dir)
      .map((file) => readFileSync(join(aws.dir, file), "latin1"))
      .join();
    expect(stored).toContain(SecretARN);
    for (const value of [FIRST, SECOND]) {
      expect(stored).not.toContain(value);
      expect(JSON.stringify(aws.events)).not.toContain(value);
    }
  });

  it("takes only a credential", async () => {
    await expect(
      aws.deploy(() => {
        new SecretsManagerSecretVersion("value", {
          config: { SecretARN, SecretString: FIRST },
        });
      }),
    ).rejects.toThrow("SecretString must be a credential");
    expect(aws.writes()).toEqual([]);
  });

  it("refuses a secret that has a value", async () => {
    store("11111111-1111-1111-1111-111111111111", "theirs");
    await expect(deploy(FIRST)).rejects.toThrow("already has a value");
    await aws.destroy();
    expect(current()).toBe("theirs");
  });

  it("finishes an interrupted create, but only with the same value", async () => {
    afterPut = () => {
      throw lostReply();
    };
    await expect(deploy(FIRST)).rejects.toThrow();
    afterPut = () => {};
    await expect(deploy(SECOND)).rejects.toThrow("another value");
    expect(current()).toBe(FIRST);
    await deploy(FIRST);
    expect(secret!.values.size).toBe(1);
    await deploy(SECOND);
    expect(current()).toBe(SECOND);
  });

  it("finishes an interrupted update", async () => {
    await deploy(FIRST);
    afterPut = () => {
      throw lostReply();
    };
    await expect(deploy(SECOND)).rejects.toThrow();
    afterPut = () => {};
    await deploy(SECOND);
    expect(current()).toBe(SECOND);
  });

  it("never replaces a value that a rotation or a tool wrote", async () => {
    await deploy(FIRST);
    store("22222222-2222-2222-2222-222222222222", "rotated");
    takeWrites();
    await deploy(FIRST);
    await expect(deploy(SECOND)).rejects.toThrow("changed outside Notation");
    expect(takeWrites()).toEqual([]);
    expect(current()).toBe("rotated");
  });

  it("doesn't write while a rotation is pending", async () => {
    await deploy(FIRST);
    secret!.labels.AWSPENDING = "33333333-3333-3333-3333-333333333333";
    await expect(deploy(SECOND)).rejects.toThrow("AWSPENDING");
    expect(current()).toBe(FIRST);
  });

  it("leaves the value in place on a destroy", async () => {
    await deploy(FIRST);
    await aws.destroy();
    expect(current()).toBe(FIRST);
  });

  it("fails for a secret that AWS is about to delete", async () => {
    secret!.DeletedDate = new Date();
    await expect(deploy(FIRST)).rejects.toThrow("about to delete");
  });
});

describe("SecretsManagerRotation", () => {
  const weekly = { ScheduleExpression: "rate(7 days)" };
  const deploy = (config: Record<string, unknown> = {}) =>
    aws.deploy(() => {
      new SecretsManagerRotation("rotation", {
        config: {
          SecretARN,
          RotationLambdaARN,
          RotationRules: weekly,
          ...config,
        },
      });
    });

  it("ignores the days that AWS calculates, and repairs the schedule", async () => {
    await deploy();
    takeWrites();
    await deploy();
    expect(takeWrites()).toEqual([]);
    secret!.rotation.RotationRules = { AutomaticallyAfterDays: 90 };
    await deploy();
    expect(secret!.rotation.RotationRules).toMatchObject(weekly);
    await deploy({ RotationRules: { AutomaticallyAfterDays: 10 } });
    takeWrites();
    await deploy({ RotationRules: { AutomaticallyAfterDays: 10 } });
    expect(takeWrites()).toEqual([]);
  });

  it("turns on a rotation that someone canceled, and cancels its own", async () => {
    await deploy();
    secret!.rotation.RotationEnabled = false;
    await deploy();
    expect(secret!.rotation.RotationEnabled).toBe(true);
    await aws.destroy();
    expect(secret!.rotation.RotationEnabled).toBe(false);
  });

  it("refuses a rotation that exists, also after a lost answer", async () => {
    secret!.rotation = { RotationEnabled: true, RotationLambdaARN: "theirs" };
    await expect(deploy()).rejects.toThrow("already has a rotation");
    await aws.destroy();
    expect(secret!.rotation.RotationEnabled).toBe(true);

    secret!.rotation = {};
    afterRotate = () => {
      throw lostReply();
    };
    await expect(deploy()).rejects.toThrow();
    await expect(deploy()).rejects.toThrow("already has a rotation");
  });

  it("refuses a secret that a partner rotates", async () => {
    secret!.rotation = { ExternalSecretRotationRoleArn: "arn:role" };
    await expect(deploy()).rejects.toThrow("rotated by a partner");
    expect(takeWrites()).toEqual([]);
  });

  it("doesn't change or cancel it while a rotation is pending", async () => {
    await deploy();
    takeWrites();
    secret!.labels = { AWSCURRENT: "one", AWSPENDING: "two" };
    await expect(
      deploy({ RotationRules: { AutomaticallyAfterDays: 10 } }),
    ).rejects.toThrow("AWSPENDING");
    await expect(aws.destroy()).rejects.toThrow("AWSPENDING");
    expect(takeWrites()).toEqual([]);
    // A rotation that has finished can leave the label on the current version.
    secret!.labels = { AWSCURRENT: "two", AWSPENDING: "two" };
    await aws.destroy();
    expect(takeWrites()).toEqual(["CancelRotateSecret"]);
  });

  it("refuses to drop the duration, and two schedules", async () => {
    await deploy({ RotationRules: { ...weekly, Duration: "3h" } });
    await expect(deploy()).rejects.toThrow("removes the Duration");
    await expect(
      deploy({ RotationRules: { ...weekly, AutomaticallyAfterDays: 7 } }),
    ).rejects.toThrow("either");
  });

  it("keeps the duration that someone else set, while the schedule is the same", async () => {
    await deploy();
    secret!.rotation.RotationRules.Duration = "3h";
    await deploy({ RotationLambdaARN: `${RotationLambdaARN}-2` });
    expect(secret!.rotation).toMatchObject({
      RotationLambdaARN: `${RotationLambdaARN}-2`,
      RotationRules: { ...weekly, Duration: "3h" },
    });
    // The window could be too long for another schedule.
    await deploy({
      RotationRules: { ScheduleExpression: "rate(4 hours)" },
    });
    expect(secret!.rotation.RotationRules).not.toHaveProperty("Duration");
  });

  it("deletes the rotation of a secret that is gone", async () => {
    await deploy();
    secret = undefined;
    await aws.destroy();
  });
});
