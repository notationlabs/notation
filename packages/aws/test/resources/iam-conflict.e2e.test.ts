import { it } from "vitest";
import type { BaseResource } from "@notation/resource";
import {
  IAMGroupMembership,
  IAMGroupPolicyAttachment,
  IAMOpenIdConnectProvider,
  IAMSamlProvider,
  IAMServiceLinkedRole,
  IAMSSHPublicKey,
  IAMUserPolicyAttachment,
} from "src/resources/iam";
import { describeE2e, runPrefix } from "../e2e";
import { expectConflict } from "./conflict";
import { example as membership } from "./iam-group-membership.example";
import { example as groupAttachment } from "./iam-group-policy-attachment.example";
import { example as oidc } from "./iam-open-id-connect-provider.example";
import { example as saml } from "./iam-saml-provider.example";
import { example as linkedRole } from "./iam-service-linked-role.example";
import { example as sshKey } from "./iam-ssh-public-key.example";
import { example as userAttachment } from "./iam-user-policy-attachment.example";

type Case = {
  name: string;
  first: (prefix: string) => BaseResource;
  /** Takes the params of the first. */
  second: (params: any, prefix: string) => BaseResource;
  refusal?: RegExp;
};

const cases: Case[] = [
  {
    name: "IAMUserPolicyAttachment",
    first: (prefix) =>
      new IAMUserPolicyAttachment("first", userAttachment(prefix)),
    second: (config) => new IAMUserPolicyAttachment("second", { config }),
  },
  {
    name: "IAMGroupPolicyAttachment",
    first: (prefix) =>
      new IAMGroupPolicyAttachment("first", groupAttachment(prefix)),
    second: (config) => new IAMGroupPolicyAttachment("second", { config }),
  },
  {
    name: "IAMGroupMembership",
    first: (prefix) => new IAMGroupMembership("first", membership(prefix)),
    second: (config) => new IAMGroupMembership("second", { config }),
  },
  {
    name: "IAMSSHPublicKey",
    first: (prefix) => new IAMSSHPublicKey("first", sshKey(prefix)),
    second: (config) => new IAMSSHPublicKey("second", { config }),
    refusal: /Duplicate SSH public key/,
  },
  {
    name: "IAMOpenIdConnectProvider",
    first: (prefix) => new IAMOpenIdConnectProvider("first", oidc(prefix)),
    second: (_params, prefix) =>
      new IAMOpenIdConnectProvider("second", { config: oidc(prefix).changed }),
    refusal: /already exists/i,
  },
  {
    name: "IAMSamlProvider",
    first: (prefix) => new IAMSamlProvider("first", saml(prefix)),
    second: (_params, prefix) =>
      new IAMSamlProvider("second", { config: saml(prefix).changed }),
    refusal: /already exists/i,
  },
  {
    name: "IAMServiceLinkedRole",
    first: (prefix) => new IAMServiceLinkedRole("first", linkedRole(prefix)),
    second: (_params, prefix) =>
      new IAMServiceLinkedRole("second", {
        config: linkedRole(prefix).changed,
      }),
    refusal: /leave it out of your code/,
  },
];

describeE2e("IAM resources that exist", () => {
  it.each(cases)(
    "$name refuses to take one over",
    async ({ name, first, second, refusal }) => {
      const prefix = `${runPrefix}-${cases.findIndex((c) => c.name === name)}`;
      await expectConflict({
        prefix,
        first: () => first(prefix),
        second: (params) => second(params, prefix),
        refusal,
      });
    },
  );
});
