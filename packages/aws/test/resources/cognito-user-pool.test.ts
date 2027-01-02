import { afterEach, describe, expect, it, vi } from "vitest";
import { AwsError } from "@notation/blueprints-aws-cognito-identity-provider";
import {
  ResourceAlreadyExistsError,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import {
  CognitoGroup,
  CognitoIdentityProvider,
  CognitoUserPool,
  CognitoUserPoolClient,
  CognitoUserPoolDomain,
} from "src/resources/cognito-identity-provider";
import { cognitoIdentityProviderClient } from "src/resources/cognito-identity-provider/client";

const Id = "eu-west-2_abc123";
const Arn = `arn:aws:cognito-idp:eu-west-2:123456789012:userpool/${Id}`;

function answer(method: string, run: (input: any) => unknown = () => {}) {
  return vi
    .spyOn(cognitoIdentityProviderClient() as any, method)
    .mockImplementation(async (input) => run(input) ?? {});
}

const fail = (code: string, kind?: "already exists") => () => {
  throw new AwsError({
    service: "cognito-identity-provider",
    call: "AnyCall",
    message: code,
    code,
    status: 400,
    matched: kind && { kind, code, status: 400 },
  });
};

afterEach(() => {
  vi.restoreAllMocks();
});

const team = { Name: "team", AttributeDataType: "String" as const };
const livePool = (settings: object = {}) =>
  answer("describeUserPool", () => ({
    UserPool: { Id, Arn, Name: "shop", ...settings },
  }));
const pool = new CognitoUserPool("pool", { config: { PoolName: "shop" } });
const update = (patch: object, params: object = {}) =>
  pool.update!(
    { Id },
    patch as never,
    { PoolName: "shop", ...params } as never,
    {} as never,
  );

describe("CognitoUserPool", () => {
  it("keeps the live value of each setting that config doesn't set", async () => {
    livePool({
      MfaConfiguration: "ON",
      DeletionProtection: "ACTIVE",
      EmailConfiguration: { EmailSendingAccount: "COGNITO_DEFAULT" },
      AdminCreateUserConfig: {
        AllowAdminCreateUserOnly: true,
        UnusedAccountValidityDays: 7,
      },
    });
    const put = answer("updateUserPool");
    await update(
      { UserPoolTier: "LITE", EmailConfiguration: undefined },
      { UserPoolTier: "LITE", Tags: { team: "shop" } },
    );
    expect(put.mock.calls).toEqual([
      [
        {
          UserPoolId: Id,
          PoolName: "shop",
          UserPoolTier: "LITE",
          MfaConfiguration: "ON",
          DeletionProtection: "ACTIVE",
          AdminCreateUserConfig: { AllowAdminCreateUserOnly: true },
          UserPoolTags: { team: "shop" },
        },
      ],
    ]);
  });

  it("keeps live members of an object until config changes that object", async () => {
    const PasswordPolicy = { MinimumLength: 12, RequireSymbols: false };
    const SignInPolicy = { AllowedFirstAuthFactors: ["PASSWORD", "WEB_AUTHN"] };
    livePool({
      Policies: {
        PasswordPolicy: { ...PasswordPolicy, TemporaryPasswordValidityDays: 7 },
        SignInPolicy,
      },
      LambdaConfig: { PostConfirmation: Arn, PreSignUp: "outside" },
      AccountRecoverySetting: {
        RecoveryMechanisms: [{ Priority: 1, Name: "verified_email" }],
      },
    });
    const put = answer("updateUserPool");
    const params = {
      PoolName: "renamed",
      Policies: { PasswordPolicy },
      LambdaConfig: { PostConfirmation: Arn },
    };
    await update({ PoolName: "renamed" }, params);
    expect(put.mock.calls[0]![0]).toMatchObject({
      PoolName: "renamed",
      Policies: {
        PasswordPolicy: { ...PasswordPolicy, TemporaryPasswordValidityDays: 7 },
        SignInPolicy,
      },
      LambdaConfig: { PostConfirmation: Arn, PreSignUp: "outside" },
    });

    const LambdaConfig = { PostAuthentication: Arn };
    await update({ LambdaConfig }, { ...params, LambdaConfig });
    expect(put.mock.calls[1]![0]).toEqual(
      expect.objectContaining({
        Policies: expect.objectContaining({ SignInPolicy }),
        LambdaConfig,
      }),
    );
  });

  it("adds only the attributes that the pool lacks, 25 in a call", async () => {
    livePool({
      SchemaAttributes: [{ Name: "email" }, { Name: "custom:team" }],
    });
    const put = answer("updateUserPool");
    const add = answer("addCustomAttributes");
    const added = Array.from({ length: 26 }, (_, i) => ({
      ...team,
      Name: `a${i}`,
    }));
    const Schema = [team, ...added];
    await update({ Schema }, { Schema });
    expect(put).not.toHaveBeenCalled();
    expect(add.mock.calls.map(([input]) => input)).toEqual([
      { UserPoolId: Id, CustomAttributes: added.slice(0, 25) },
      { UserPoolId: Id, CustomAttributes: added.slice(25) },
    ]);
    const read = await pool.read!({ Id }, undefined, {
      PoolName: "shop",
      Schema,
    } as never);
    expect(read).toMatchObject({ Schema: [team] });
  });

  it.each([
    ["removes an attribute", [], "can't remove the attribute team"],
    [
      "changes an attribute",
      [{ ...team, Mutable: true }],
      "can't change the attribute team",
    ],
    [
      "adds a standard attribute",
      [team, { ...team, Name: "email" }],
      "standard attribute email",
    ],
    ["adds a custom attribute", [{ ...team, Name: "plan" }, team], undefined],
  ])("checks a change that %s", (_, Schema, message) => {
    const result = CognitoUserPool.rejectChange!(
      { PoolName: "shop", Schema: [team] },
      { PoolName: "shop", Schema },
      { replace: false },
    );
    if (message) expect(result).toContain(message);
    else expect(result).toBeUndefined();
  });

  it("reads settings in the form of config", async () => {
    livePool({
      Policies: {
        PasswordPolicy: { MinimumLength: 8, PasswordHistorySize: 0 },
        SignInPolicy: { AllowedFirstAuthFactors: ["PASSWORD"] },
      },
      AutoVerifiedAttributes: ["email", "phone_number"],
      DeviceConfiguration: {},
      UserPoolTags: { "aws:set": "by AWS", team: "shop" },
      MfaConfiguration: "OFF",
    });
    const read = await pool.read!({ Id }, undefined, {
      PoolName: "shop",
      Policies: { PasswordPolicy: { MinimumLength: 12 } },
      AutoVerifiedAttributes: ["phone_number", "email"],
      DeviceConfiguration: { ChallengeRequiredOnNewDevice: false },
      LambdaConfig: { PreSignUp: Arn },
    } as never);
    expect(read).toEqual({
      Id,
      Arn,
      PoolName: "shop",
      Policies: { PasswordPolicy: { MinimumLength: 8 } },
      AutoVerifiedAttributes: ["phone_number", "email"],
      DeviceConfiguration: { ChallengeRequiredOnNewDevice: false },
      LambdaConfig: {},
      Tags: { team: "shop" },
    });
  });

  it.each([
    [{ DeletionProtection: "ACTIVE" }, "deletion protection"],
    [{ Domain: "shop-login" }, "the domain shop-login"],
  ])("says why Cognito refuses a delete: %o", async (settings, message) => {
    livePool(settings);
    answer("deleteUserPool", fail("InvalidParameterException"));
    const put = answer("updateUserPool");
    const error = await pool.delete({ Id }, {} as never).catch((e) => e);
    expect(ResourceDeletionRefusedError.is(error)).toBe(true);
    expect(error.message).toContain(message);
    expect(put).not.toHaveBeenCalled();
  });

  it("takes the answer 400 for a missing pool", async () => {
    answer("describeUserPool", fail("ResourceNotFoundException"));
    answer("deleteUserPool", fail("ResourceNotFoundException"));
    const error = await pool.read!({ Id }).catch((e) => e);
    expect(ResourceNotFoundError.is(error)).toBe(true);
    await pool.delete({ Id }, {} as never);
  });
});

describe("CognitoUserPoolClient", () => {
  it("never sends or returns the secret", async () => {
    const key = { UserPoolId: Id, ClientId: "client" };
    answer("describeUserPoolClient", () => ({
      UserPoolClient: {
        ...key,
        ClientName: "web",
        ClientSecret: "secret",
        EnableTokenRevocation: true,
      },
    }));
    const put = answer("updateUserPoolClient");
    const params = { UserPoolId: Id, ClientName: "web", LogoutURLs: [] };
    const client = new CognitoUserPoolClient("web", { config: params });
    expect(await client.read!(key, undefined, params)).toEqual({
      ...key,
      ClientName: "web",
      LogoutURLs: [],
    });
    await client.update!(key, { LogoutURLs: [] } as never, params, {} as never);
    expect(put).toHaveBeenCalledWith({
      ...key,
      ClientName: "web",
      LogoutURLs: [],
      EnableTokenRevocation: true,
    });
  });
});

describe("CognitoGroup", () => {
  const config = { UserPoolId: Id, GroupName: "editors", Precedence: 1 };
  const group = new CognitoGroup("editors", { config });

  it("doesn't report an existing group as one that deploy can take over", async () => {
    answer("createGroup", fail("GroupExistsException", "already exists"));
    const error = await group.create(config).catch((e) => e);
    expect(error.message).toContain("already has a group named editors");
    expect(ResourceAlreadyExistsError.is(error)).toBe(false);
  });

  it("keeps a role that config doesn't set, and refuses to remove one", async () => {
    answer("getGroup", () => ({ Group: { ...config, RoleArn: "role" } }));
    const put = answer("updateGroup");
    const params = { ...config, Precedence: 2 };
    await group.update!(
      config,
      { Precedence: 2 } as never,
      params,
      {} as never,
    );
    expect(put).toHaveBeenCalledWith({ ...params, RoleArn: "role" });
    const reject = (previous: object) =>
      CognitoGroup.rejectChange!(previous, config, { replace: false });
    expect(reject({ ...config, RoleArn: "role" })).toContain("RoleArn");
    expect(reject(config)).toBeUndefined();
  });
});

describe("CognitoIdentityProvider", () => {
  const key = { UserPoolId: Id, ProviderName: "Google" };
  const params = {
    ...key,
    ProviderType: "Google" as const,
    ProviderDetails: { client_id: "1" },
  };
  const google = new CognitoIdentityProvider("google", { config: params });

  // An empty mapping would also remove the one that Cognito added.
  it.each([
    [undefined, { username: "sub" }],
    [{ name: "name" }, { username: "sub", name: "name" }],
  ])("keeps the username in the mapping %o", async (AttributeMapping, sent) => {
    answer("describeIdentityProvider", () => ({
      IdentityProvider: {
        ...params,
        AttributeMapping: { email: "email", username: "sub" },
      },
    }));
    const put = answer("updateIdentityProvider");
    await google.update!(
      key,
      { AttributeMapping } as never,
      { ...params, AttributeMapping } as never,
      {} as never,
    );
    expect(put).toHaveBeenCalledWith(
      expect.objectContaining({ AttributeMapping: sent }),
    );
  });

  it("refuses to be replaced", () => {
    expect(
      CognitoIdentityProvider.rejectChange!(params, params, { replace: true }),
    ).toContain("users can't sign in through it");
  });
});

describe("CognitoUserPoolDomain", () => {
  const config = { UserPoolId: Id, Domain: "shop" };
  const reject = (previous: object, replace: boolean) =>
    CognitoUserPoolDomain.rejectChange!(previous, config, { replace });

  it("refuses to be replaced, and to lose a setting", () => {
    expect(reject(config, true)).toContain("sign-in pages");
    expect(reject({ ...config, ManagedLoginVersion: 2 }, false)).toContain(
      "ManagedLoginVersion",
    );
    expect(reject(config, false)).toBeUndefined();
  });
});
