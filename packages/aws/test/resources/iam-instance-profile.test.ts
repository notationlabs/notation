import { afterEach, expect, it, vi } from "vitest";
import { AwsError } from "@notation/blueprints-aws-iam";
import { ResourceOperationPendingError } from "@notation/resource";
import { IAMInstanceProfile } from "src/resources/iam";
import { iamClient } from "src/resources/utils/aws-clients";

const key = { InstanceProfileName: "web" };
const config = { ...key, RoleName: "new" };
const profile = new IAMInstanceProfile("profile", { config });

let role: string | undefined;
let calls: string[];

function answer(method: string, run: (input: any) => unknown = () => {}) {
  return vi
    .spyOn(iamClient() as any, method)
    .mockImplementation(async (input) => {
      if (method !== "getInstanceProfile") calls.push(method);
      return run(input) ?? {};
    });
}

function fake(current?: string) {
  role = current;
  calls = [];
  answer("getInstanceProfile", () => ({
    InstanceProfile: { Roles: role ? [{ RoleName: role }] : [] },
  }));
  answer("createInstanceProfile");
  answer("addRoleToInstanceProfile", ({ RoleName }) => void (role = RoleName));
  answer("removeRoleFromInstanceProfile", () => void (role = undefined));
  answer("deleteInstanceProfile");
}

function refuseRole(code: string, kind: string, status: number) {
  answer("addRoleToInstanceProfile", () => {
    throw new AwsError({
      service: "iam",
      call: "AddRoleToInstanceProfile",
      message: code,
      code,
      status,
      matched: { kind, code, status },
    } as any);
  });
}

const update = (RoleName?: string) =>
  profile.update!(
    key,
    { RoleName } as never,
    { ...key, RoleName },
    {} as never,
  );

afterEach(() => {
  vi.restoreAllMocks();
});

it("removes the old role before it adds the new one", async () => {
  fake("old");
  await update("new");
  expect(calls).toEqual([
    "removeRoleFromInstanceProfile",
    "addRoleToInstanceProfile",
  ]);
  expect(role).toBe("new");
});

it("removes the role that config no longer has", async () => {
  fake("old");
  await update(undefined);
  expect(calls).toEqual(["removeRoleFromInstanceProfile"]);
});

it("takes the role out before it deletes the profile", async () => {
  fake("old");
  await profile.delete(key, {} as never);
  expect(calls).toEqual([
    "removeRoleFromInstanceProfile",
    "deleteInstanceProfile",
  ]);
});

it("waits for a new role without creating the profile again", async () => {
  fake();
  refuseRole("NoSuchEntityException", "not found", 404);
  const error = await profile.create(config).catch((error) => error);
  expect(ResourceOperationPendingError.is(error)).toBe(true);

  fake();
  await profile.create(config, error.callbackContext);
  expect(calls).toEqual(["addRoleToInstanceProfile"]);
});

it("deletes the profile it made when IAM refuses the role", async () => {
  fake();
  refuseRole("UnmodifiableEntityException", "refused", 400);
  await expect(profile.create(config)).rejects.toThrow(
    "deleted the profile again",
  );
  expect(calls).toEqual([
    "createInstanceProfile",
    "addRoleToInstanceProfile",
    "deleteInstanceProfile",
  ]);
});

it("never deletes a profile that it didn't make", async () => {
  fake();
  answer("createInstanceProfile", () => {
    throw new Error("EntityAlreadyExists");
  });
  await expect(profile.create(config)).rejects.toThrow("EntityAlreadyExists");
  expect(calls).toEqual(["createInstanceProfile"]);
});
