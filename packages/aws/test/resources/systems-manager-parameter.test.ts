import { afterEach, expect, it, vi } from "vitest";
import { AwsError } from "@notation/blueprints-aws-ssm";
import {
  ResourceAlreadyExistsError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type BaseResource,
} from "@notation/resource";
import { systemsManagerClient } from "src/resources/ssm/client";
import { SystemsManagerParameter } from "src/resources/ssm";

const config = {
  Name: "/shop/key",
  Type: "SecureString" as const,
  Value: "secret",
};
const parameter = new SystemsManagerParameter("key", { config });

function answer(method: string, run: (input: any) => unknown) {
  return vi
    .spyOn(systemsManagerClient() as any, method)
    .mockImplementation(async (input) => run(input) ?? {});
}

afterEach(() => {
  vi.restoreAllMocks();
});

it("doesn't report an existing parameter as one that deploy can take over", async () => {
  const details = { code: "ParameterAlreadyExists", status: 400 };
  const put = answer("putParameter", () => {
    throw new AwsError({
      service: "ssm",
      call: "PutParameter",
      message: "The parameter already exists.",
      ...details,
      matched: { kind: "already exists", ...details },
    });
  });
  const error = await parameter.create(config).catch((error) => error);
  expect(error.message).toContain("/shop/key already exists");
  expect(ResourceAlreadyExistsError.is(error)).toBe(false);
  expect(put).toHaveBeenCalledWith(
    expect.objectContaining({ Overwrite: false }),
  );
});

it("takes the answer 400 for a missing parameter", async () => {
  const missing = () => {
    throw new AwsError({
      service: "ssm",
      call: "GetParameter",
      message: "UnknownError",
      code: "ParameterNotFound",
      status: 400,
    });
  };
  answer("getParameter", missing);
  answer("deleteParameter", missing);
  const key = { Name: config.Name };
  const error = await parameter.read!(key).catch((error) => error);
  expect(ResourceNotFoundError.is(error)).toBe(true);
  await parameter.delete(key, {} as never);
});

it("sends the stored value when only another field changes", async () => {
  const get = answer("getParameter", () => ({
    Parameter: { Value: "stored" },
  }));
  answer("describeParameters", () => ({
    Parameters: [{ Name: config.Name, KeyId: "alias/aws/ssm" }],
  }));
  const put = answer("putParameter", () => {});
  // Deploy leaves out a credential that the parameter already has.
  const params = { ...config, Value: undefined as never, Description: "New" };
  await parameter.update!(
    { Name: config.Name },
    { Description: "New" } as never,
    params,
    {} as never,
  );
  expect(get).toHaveBeenCalledWith({ Name: config.Name, WithDecryption: true });
  expect(put).toHaveBeenCalledWith(
    expect.objectContaining({ Value: "stored", Overwrite: true }),
  );
});

it("waits for the key of a parameter that AWS doesn't list yet", async () => {
  answer("describeParameters", () => ({ Parameters: [] }));
  const put = answer("putParameter", () => {});
  const key = { Name: config.Name };
  const patch = { Value: "secret" } as never;
  const error = await parameter.update!(key, patch, config, {} as never).catch(
    (error) => error,
  );
  expect(ResourceOperationPendingError.is(error)).toBe(true);
  expect(put).not.toHaveBeenCalled();
});

it.each([
  ["keeps the key that someone else has set", {}, "alias/theirs"],
  ["removes the key that the last deploy had", { KeyId: undefined }, undefined],
])("%s", async (_, patch, KeyId) => {
  answer("describeParameters", () => ({
    Parameters: [{ Name: config.Name, KeyId: "alias/theirs" }],
  }));
  const put = answer("putParameter", () => {});
  await parameter.update!(
    { Name: config.Name },
    { Value: "secret", ...patch } as never,
    config,
    {} as never,
  );
  expect(put.mock.calls[0]![0]).toMatchObject({ Value: "secret", KeyId });
});

it("makes no new version when only the tags change", async () => {
  const put = answer("putParameter", () => {});
  answer("listTagsForResource", () => ({
    TagList: [
      { Key: "old", Value: "1" },
      { Key: "aws:set", Value: "by AWS" },
    ],
  }));
  const remove = answer("removeTagsFromResource", () => {});
  const add = answer("addTagsToResource", () => {});
  const Tags = { team: "shop" };
  await parameter.update!(
    { Name: config.Name },
    { Tags } as never,
    { ...config, Tags },
    {} as never,
  );
  const resource = { ResourceType: "Parameter", ResourceId: config.Name };
  expect(remove).toHaveBeenCalledWith({ ...resource, TagKeys: ["old"] });
  expect(add).toHaveBeenCalledWith({
    ...resource,
    Tags: [{ Key: "team", Value: "shop" }],
  });
  expect(put).not.toHaveBeenCalled();
});

it("leaves out what the list doesn't return yet", async () => {
  answer("getParameter", () => ({ Parameter: { ARN: "arn", Version: 1 } }));
  answer("describeParameters", () => ({ Parameters: [] }));
  answer("listTagsForResource", () => ({ TagList: [] }));
  await expect(parameter.read!({ Name: config.Name })).resolves.toEqual({
    Name: config.Name,
    ARN: "arn",
    Version: 1,
    Tags: {},
  });
});

it("refuses to move an advanced parameter back, or to reuse its name", () => {
  const reject = (parameter as BaseResource).rejectChange!;
  const advanced = { ...config, Tier: "Advanced" as const };
  expect(reject(advanced, config, { replace: false })).toContain(
    "back to Standard",
  );
  expect(reject(advanced, config, { replace: true })).toBeUndefined();
  expect(reject(config, advanced, { replace: false })).toBeUndefined();
  expect(reject(advanced, undefined, { replace: false })).toBeUndefined();
  expect(reject(config, config, { replace: true, requested: true })).toContain(
    "30 seconds",
  );
});

it("refuses a key for a parameter that isn't encrypted", async () => {
  const plain = new SystemsManagerParameter("plain", {
    config: { ...config, Type: "String", KeyId: "alias/shop" },
  });
  await expect(plain.getParams()).rejects.toThrow("SecureString");
});
