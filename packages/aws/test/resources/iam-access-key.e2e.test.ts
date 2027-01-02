import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import * as v from "valibot";
import { expect, it } from "vitest";
import { resource } from "@notation/resource";
import { IAMAccessKey, IAMUser } from "src/resources/iam";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, region, runPrefix } from "../e2e";
import { example } from "./iam-access-key.example";
import { expectReplaceRefused, withDeployment } from "./live-deployment";

let received: string | undefined;
let signedInAs: string | undefined;

/** Takes the secret as an app's own resource would, and signs in with it. */
const SignInCheck = resource<{
  Key: { AccessKeyId: string };
  CreateParams: { AccessKeyId: string; SecretAccessKey: string };
  UpdateParams: { SecretAccessKey: string };
  ReadResult: {};
}>({ type: "test/app/SignInCheck", provider: "test", deletes: false })
  .defineSchema({
    AccessKeyId: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: v.string(),
    },
    SecretAccessKey: {
      propertyType: "param",
      presence: "required",
      sensitive: true,
      value: v.string(),
    },
  } as const)
  .defineOperations({
    create: async ({ AccessKeyId, SecretAccessKey }) => {
      received = SecretAccessKey;
      signedInAs = await signIn({
        accessKeyId: AccessKeyId,
        secretAccessKey: SecretAccessKey,
      });
    },
    // Deploy passes a credential only to a param that an update can change.
    update: async () => {
      throw new Error("The secret of an access key never changes");
    },
    delete: async () => {},
  });

/** Returns the name of the user. AWS can take some seconds to know a key. */
async function signIn(credentials: {
  accessKeyId: string;
  secretAccessKey: string;
}) {
  const sts = new STSClient({ region, credentials });
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      const { Arn } = await sts.send(new GetCallerIdentityCommand({}));
      return Arn?.split("/").at(-1);
    } catch (error) {
      const { name } = error as Error;
      // The message could name the key, so the test doesn't print it.
      if (name !== "InvalidClientTokenId" || Date.now() > deadline) {
        throw new Error(`The new key can't sign in: ${name}`);
      }
      await sleep(1_000);
    }
  }
}

describeE2e("IAMAccessKey", () => {
  testLifecycle(IAMAccessKey, runPrefix, example);

  it("passes on a secret that works, and keeps it out of the state", async () => {
    const prefix = `${runPrefix}-secret`;
    const declare = () => {
      const key = new IAMAccessKey("subject", example(prefix));
      new SignInCheck("check", {
        config: {
          AccessKeyId: key.outputRef("AccessKeyId"),
          SecretAccessKey: key.credentials.SecretAccessKey,
        },
      });
    };
    await withDeployment(prefix, declare, async ({ deploy, dir }) => {
      await deploy(declare);
      expect(signedInAs).toBe(`${prefix}-user`);
      const state = readdirSync(dir)
        .map((file) => readFileSync(join(dir, file), "latin1"))
        .join("\n");
      // Compared here, so that a failure doesn't print the secret.
      expect(state.includes(`${prefix}-user`)).toBe(true);
      expect(state.includes(received!)).toBe(false);
    });
  });

  it("refuses to be replaced", async () => {
    const prefix = `${runPrefix}-keep`;
    const declare = (owner: "one" | "two") => () => {
      const users = {
        one: new IAMUser("one", { config: { UserName: `${prefix}-one` } }),
        two: new IAMUser("two", { config: { UserName: `${prefix}-two` } }),
      };
      const UserName = users[owner].outputRef("UserName");
      return new IAMAccessKey("subject", { config: { UserName } });
    };
    await expectReplaceRefused({
      prefix,
      before: declare("one"),
      after: declare("two"),
      refusal: "Replacing this IAMAccessKey would delete",
    });
  });
});
