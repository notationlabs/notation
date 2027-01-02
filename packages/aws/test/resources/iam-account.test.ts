import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  IAMAccountAlias,
  IAMAccountPasswordPolicy,
  IAMOutboundWebIdentityFederation,
  IAMSigningCertificate,
  IAMSSHPublicKey,
  IAMUser,
} from "src/resources/iam";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

type Credential = { id: string; Status: string };

let alias: string | undefined;
let policy: Record<string, any> | undefined;
let issuer: string | undefined;
let keys: Credential[];
let failures: Record<string, Error[]>;
/** Runs after a call has applied, to lose its answer. */
let lost: string | undefined;
let fake: ReturnType<typeof fakeDeploys>;

const missing = () => awsError("NoSuchEntityException", "Not found", 404);
const fail = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const applied = (call: string) => {
  if (lost !== call) return;
  lost = undefined;
  throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
};
const credential = (id: string) => {
  const found = keys.find((key) => key.id === id);
  if (!found) throw missing();
  return found;
};
const add = (duplicate: string) => {
  if (keys.length > 0) throw awsError(duplicate, "Duplicate");
  const added = { id: `ID${keys.length + 1}`, Status: "Active" };
  keys.push(added);
  return added;
};
const discard = (id: string) => {
  credential(id);
  keys = keys.filter((key) => key.id !== id);
};

beforeEach(() => {
  alias = undefined;
  policy = undefined;
  issuer = undefined;
  keys = [];
  failures = {};
  lost = undefined;
  fake = fakeDeploys(
    sdkClient("iam", "IAMClient"),
    [
      IAMAccountAlias,
      IAMAccountPasswordPolicy,
      IAMOutboundWebIdentityFederation,
      IAMSigningCertificate,
      IAMSSHPublicKey,
      IAMUser,
    ],
    {
      ListAccountAliases: () => ({ AccountAliases: alias ? [alias] : [] }),
      CreateAccountAlias({ AccountAlias }) {
        fail("CreateAccountAlias");
        alias = AccountAlias;
        applied("CreateAccountAlias");
      },
      DeleteAccountAlias({ AccountAlias }) {
        if (alias !== AccountAlias) throw missing();
        alias = undefined;
      },
      GetAccountPasswordPolicy() {
        fail("GetAccountPasswordPolicy");
        if (!policy) throw missing();
        return { PasswordPolicy: policy };
      },
      UpdateAccountPasswordPolicy(input) {
        fail("UpdateAccountPasswordPolicy");
        policy = {
          MinimumPasswordLength: 6,
          RequireSymbols: false,
          RequireNumbers: false,
          MaxPasswordAge: 0,
          ExpirePasswords: Boolean(input.MaxPasswordAge),
          ...input,
        };
      },
      DeleteAccountPasswordPolicy() {
        if (!policy) throw missing();
        policy = undefined;
      },
      GetOutboundWebIdentityFederationInfo() {
        if (!issuer) throw awsError("FeatureDisabledException", "Off", 404);
        return { IssuerIdentifier: issuer, JwtVendingEnabled: true };
      },
      EnableOutboundWebIdentityFederation() {
        fail("EnableOutboundWebIdentityFederation");
        issuer = "https://issuer.example";
      },
      DisableOutboundWebIdentityFederation() {
        if (!issuer) throw awsError("FeatureDisabledException", "Off", 404);
        issuer = undefined;
      },
      UploadSSHPublicKey() {
        const { id, Status } = add("DuplicateSSHPublicKeyException");
        applied("UploadSSHPublicKey");
        return { SSHPublicKey: { SSHPublicKeyId: id, Status } };
      },
      GetSSHPublicKey({ SSHPublicKeyId }) {
        const { Status } = credential(SSHPublicKeyId);
        return { SSHPublicKey: { SSHPublicKeyId, Status, Fingerprint: "aa" } };
      },
      UpdateSSHPublicKey({ SSHPublicKeyId, Status }) {
        credential(SSHPublicKeyId).Status = Status;
      },
      DeleteSSHPublicKey: ({ SSHPublicKeyId }) => discard(SSHPublicKeyId),
      UploadSigningCertificate() {
        const { id, Status } = add("DuplicateCertificateException");
        return { Certificate: { CertificateId: id, Status } };
      },
      // The certificate is on the second page.
      ListSigningCertificates: ({ Marker }) =>
        Marker
          ? {
              Certificates: keys.map(({ id, Status }) => ({
                CertificateId: id,
                Status,
              })),
              IsTruncated: false,
            }
          : { Certificates: [], IsTruncated: true, Marker: "next" },
      UpdateSigningCertificate({ CertificateId, Status }) {
        credential(CertificateId).Status = Status;
      },
      DeleteSigningCertificate: ({ CertificateId }) => discard(CertificateId),
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);

describe("IAMAccountAlias", () => {
  const deploy = (AccountAlias: string) =>
    fake.deploy(() => {
      new IAMAccountAlias("alias", { config: { AccountAlias } });
    });

  it("sets, changes, repairs and deletes the alias", async () => {
    await deploy("shop");
    await deploy("shop");
    expect(calls()).toEqual(["CreateAccountAlias"]);
    await deploy("shop-two");
    expect(alias).toBe("shop-two");
    alias = "other";
    await deploy("shop-two");
    expect(alias).toBe("shop-two");
    await fake.destroy();
    expect(alias).toBeUndefined();
  });

  it("doesn't take over an alias", async () => {
    alias = "theirs";
    await expect(deploy("shop")).rejects.toThrow("Refusing to take over");
    await fake.destroy();
    expect(alias).toBe("theirs");
    expect(calls()).toEqual([]);
  });

  it("doesn't delete an alias that someone else set later", async () => {
    await deploy("shop");
    alias = "theirs";
    await fake.destroy();
    expect(alias).toBe("theirs");
  });

  it("says that an alias is taken", async () => {
    const taken = () => awsError("EntityAlreadyExistsException", "Taken.", 409);
    failures.CreateAccountAlias = [taken()];
    await expect(deploy("shop")).rejects.toThrow(/shop is taken.*Choose/);
    await deploy("shop");
    failures.CreateAccountAlias = [taken()];
    await expect(deploy("shop-two")).rejects.toThrow("shop-two is taken");
    expect(alias).toBe("shop");
  });

  it("doesn't adopt the alias of a create whose answer was lost", async () => {
    lost = "CreateAccountAlias";
    await expect(deploy("shop")).rejects.toThrow();
    await expect(deploy("shop")).rejects.toThrow("An interrupted deploy");
    expect(alias).toBe("shop");
  });

  it.each(["123456789012", "a--b", "-ab", "Shop"])("refuses %s", (name) =>
    expect(deploy(name)).rejects.toThrow(),
  );
});

describe("IAMAccountPasswordPolicy", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof IAMAccountPasswordPolicy>[1]
  >["config"];
  const base = { MinimumPasswordLength: 14, RequireSymbols: true };
  const deploy = (config: Config) =>
    fake.deploy(() => {
      new IAMAccountPasswordPolicy("passwords", { config });
    });

  it("sets the rules, and then changes nothing", async () => {
    await deploy(base);
    await deploy(base);
    expect(fake.takeWrites()).toEqual([["UpdateAccountPasswordPolicy", base]]);
  });

  it("keeps a rule that someone else added", async () => {
    await deploy(base);
    Object.assign(policy!, { MaxPasswordAge: 90, RequireNumbers: true });
    fake.takeWrites();
    await deploy({ ...base, MinimumPasswordLength: 16 });
    const [[, sent]] = fake.takeWrites();
    expect(sent).toEqual({
      ...base,
      MinimumPasswordLength: 16,
      MaxPasswordAge: 90,
      RequireNumbers: true,
    });
  });

  it("removes a rule that the config no longer has", async () => {
    await deploy({ ...base, PasswordReusePrevention: 5 });
    await deploy(base);
    expect(policy).not.toHaveProperty("PasswordReusePrevention");
  });

  it("repairs a rule that someone removed", async () => {
    await deploy({ ...base, MaxPasswordAge: 90 });
    policy!.MaxPasswordAge = 0;
    await deploy({ ...base, MaxPasswordAge: 90 });
    expect(policy).toMatchObject({ ...base, MaxPasswordAge: 90 });
  });

  it("names a kept rule that IAM refuses", async () => {
    await deploy(base);
    policy!.HardExpiry = true;
    failures.UpdateAccountPasswordPolicy = [awsError("ValidationError")];
    await expect(
      deploy({ ...base, MinimumPasswordLength: 16 }),
    ).rejects.toThrow("HardExpiry");
  });

  it("doesn't take over or delete a policy of someone else", async () => {
    policy = { MinimumPasswordLength: 20 };
    await expect(deploy(base)).rejects.toThrow("Refusing to take over");
    await fake.destroy();
    expect(policy).toEqual({ MinimumPasswordLength: 20 });
    expect(calls()).toEqual([]);
  });

  it("doesn't take a policy for missing if it can't read it", async () => {
    failures.GetAccountPasswordPolicy = [
      awsError("AccessDenied", "You may not", 403),
    ];
    await expect(deploy(base)).rejects.toThrow("You may not");
    expect(calls()).toEqual([]);
  });

  it("deletes the policy, also when it is gone", async () => {
    await deploy(base);
    policy = undefined;
    await fake.destroy();
    await deploy(base);
    await fake.destroy();
    expect(policy).toBeUndefined();
  });
});

describe("IAMOutboundWebIdentityFederation", () => {
  const deploy = () =>
    fake.deploy(() => {
      new IAMOutboundWebIdentityFederation("issuer");
    });

  it("turns it on once, again if someone turned it off, and off", async () => {
    await deploy();
    await deploy();
    expect(calls()).toEqual(["EnableOutboundWebIdentityFederation"]);
    issuer = undefined;
    await deploy();
    expect(calls()).toEqual(["EnableOutboundWebIdentityFederation"]);
    await fake.destroy();
    expect(issuer).toBeUndefined();
  });

  it("doesn't take it over, also if it was turned on meanwhile", async () => {
    failures.EnableOutboundWebIdentityFederation = [
      awsError("FeatureEnabledException", "On", 409),
    ];
    await expect(deploy()).rejects.toThrow("Refusing to take over");
    issuer = "https://theirs.example";
    await expect(deploy()).rejects.toThrow("Refusing to take over");
    await fake.destroy();
    expect(issuer).toBe("https://theirs.example");
  });
});

describe.each([
  {
    name: "IAMSSHPublicKey",
    declare: (Body: string, Status?: "Active" | "Inactive") =>
      new IAMSSHPublicKey("credential", {
        config: { UserName: "ana", SSHPublicKeyBody: Body, Status },
      }),
    upload: "UploadSSHPublicKey",
    update: "UpdateSSHPublicKey",
  },
  {
    name: "IAMSigningCertificate",
    declare: (Body: string, Status?: "Active" | "Inactive") =>
      new IAMSigningCertificate("credential", {
        config: { UserName: "ana", CertificateBody: Body, Status },
      }),
    upload: "UploadSigningCertificate",
    update: "UpdateSigningCertificate",
  },
])("$name", ({ declare, upload, update }) => {
  const deploy = (Status?: "Active" | "Inactive", body = "ssh-rsa AAAA") =>
    fake.deploy(() => {
      declare(body, Status);
    });

  it("uploads one, changes its status and deletes it", async () => {
    await deploy();
    await deploy();
    expect(calls()).toEqual([upload]);
    await deploy("Inactive");
    expect(calls()).toEqual([update]);
    keys[0]!.Status = "Active";
    await deploy("Inactive");
    expect(keys[0]!.Status).toBe("Inactive");
    await fake.destroy();
    expect(keys).toEqual([]);
  });

  it("leaves the status alone that the config doesn't set", async () => {
    await deploy();
    keys[0]!.Status = "Inactive";
    calls();
    await deploy();
    expect(calls()).toEqual([]);
  });

  it("doesn't create an inactive one", async () => {
    await expect(deploy("Inactive")).rejects.toThrow(
      "can't create an inactive",
    );
    expect(calls()).toEqual([]);
  });

  it("doesn't change an expired one", async () => {
    await deploy("Active");
    keys[0]!.Status = "Expired";
    calls();
    await expect(deploy("Active")).rejects.toThrow("Expired");
    expect(calls()).toEqual([]);
  });

  it("doesn't take over a duplicate", async () => {
    keys.push({ id: "THEIRS", Status: "Active" });
    await expect(deploy()).rejects.toThrow("Duplicate");
    await fake.destroy();
    expect(keys).toHaveLength(1);
  });

  it("refuses to replace it", async () => {
    await deploy();
    calls();
    await expect(deploy(undefined, "ssh-rsa BBBB")).rejects.toThrow("eplac");
    expect(calls()).toEqual([]);
  });

  it("refuses a private key, and doesn't print it", async () => {
    const body = "-----BEGIN RSA PRIVATE KEY-----\nc2VjcmV0";
    const error = await deploy(undefined, body).catch((error) => error);
    expect(error.message).toContain("contains a private key");
    expect(error.message).not.toContain("c2VjcmV0");
    expect(JSON.stringify(fake.events)).not.toContain("c2VjcmV0");
    expect(calls()).toEqual([]);
  });

  it("is deleted before its user", () => {
    const Class = declare("ssh-rsa AAAA").constructor as typeof IAMSSHPublicKey;
    expect(Class.blocksDeleteOf).toEqual([IAMUser.type]);
  });
});

it("says how to go on after a lost upload", async () => {
  lost = "UploadSSHPublicKey";
  const deploy = () =>
    fake.deploy(() => {
      new IAMSSHPublicKey("key", {
        config: { UserName: "ana", SSHPublicKeyBody: "ssh-rsa AAAA" },
      });
    });
  await expect(deploy()).rejects.toThrow(/may have added.*delete it in IAM/);
  await expect(deploy()).rejects.toThrow("Duplicate");
  expect(keys).toHaveLength(1);
});
