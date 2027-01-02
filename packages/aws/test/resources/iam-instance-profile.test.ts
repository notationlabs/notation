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

function iamError(code: string, kind: string, status: number) {
  return new AwsError({
    service: "iam",
    call: "Call",
    message: code,
    code,
    status,
    matched: { kind, code, status },
  } as any);
}

/** Refuses each role but `except`. */
function refuseRole(
  code: string,
  kind: string,
  status: number,
  except?: string,
) {
  answer("addRoleToInstanceProfile", ({ RoleName }) => {
    if (RoleName !== except) throw iamError(code, kind, status);
    role = RoleName;
  });
}

const update = (RoleName?: string, context?: object) =>
  profile.update!(
    key,
    { RoleName } as never,
    { ...key, RoleName },
    {} as never,
    context as never,
  );

const updateError = (context?: object) =>
  Promise.resolve(update("new", context)).then(
    () => expect.unreachable("The update succeeded"),
    (error) => error,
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

it("adds the old role again when IAM refuses the new one", async () => {
  fake("old");
  refuseRole("AccessDenied", "unknown", 403, "old");
  const error = await updateError();
  expect(error.message).toContain("AccessDenied");
  expect(error.message).toContain("added the previous role old again");
  expect(role).toBe("old");
});

it("says that the profile may have no role when it can't add the old one", async () => {
  fake("old");
  refuseRole("AccessDenied", "unknown", 403);
  const error = await updateError();
  expect(error.message).toContain("to new: AccessDenied");
  expect(error.message).toContain("may have no role now");
});

it("waits in an update for a role that IAM doesn't find yet", async () => {
  fake("old");
  refuseRole("NoSuchEntityException", "not found", 404, "old");
  const error = await updateError();
  expect(ResourceOperationPendingError.is(error)).toBe(true);
  expect(role).toBeUndefined();

  answer("addRoleToInstanceProfile", ({ RoleName }) => void (role = RoleName));
  await update("new", error.callbackContext);
  expect(role).toBe("new");
});

it("adds the old role again when IAM never finds the new one", async () => {
  fake("old");
  refuseRole("NoSuchEntityException", "not found", 404, "old");
  let error = await updateError();
  let attempts = 1;
  while (ResourceOperationPendingError.is(error)) {
    error = await updateError(error.callbackContext);
    attempts++;
  }
  expect(attempts).toBe(10);
  expect(error.message).toContain("NoSuchEntityException");
  expect(role).toBe("old");
});

it("remembers the old role when a reply to the removal is lost", async () => {
  fake("old");
  answer("removeRoleFromInstanceProfile", () => {
    role = undefined;
    throw iamError("ServiceFailureException", "unknown", 500);
  });
  const pending = await updateError();
  expect(ResourceOperationPendingError.is(pending)).toBe(true);

  refuseRole("UnmodifiableEntityException", "refused", 400, "old");
  await updateError(pending.callbackContext);
  expect(role).toBe("old");
});

it("changes nothing when IAM refuses to remove the old role", async () => {
  fake("old");
  answer("removeRoleFromInstanceProfile", () => {
    throw iamError("AccessDenied", "unknown", 403);
  });
  const error = await updateError();
  expect(error.message).toBe("AccessDenied");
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
