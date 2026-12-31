import * as iam from "@aws-sdk/client-iam";
import { afterAll, expect, it } from "vitest";
import {
  ResourceAlreadyExistsError,
  ResourceNotFoundError,
} from "@notation/resource";
import { LambdaIamRole } from "src/resources/lambda/lambda-role";
import { LambdaRolePolicy } from "src/resources/lambda/lambda-role-policy";
import { LambdaRolePolicyAttachment } from "src/resources/lambda/lambda-role-policy-attachment";
import {
  attachedPolicyArns,
  clients,
  describeE2e,
  inlinePolicyNames,
  roleExists,
  runPrefix,
} from "../e2e";

// Calls the operations of the IAM resources directly, for the params that
// `lambda()` doesn't set and for the attachment, which it doesn't create.
describeE2e("IAM role operations", () => {
  const RoleName = `${runPrefix}-iam-role`;
  const role = new LambdaIamRole("iam-role-e2e");
  const policy = new LambdaRolePolicy("iam-role-e2e-policy", {
    config: { RoleName, PolicyName: "e2e_+=,.@-policy" },
    dependencies: { role },
  });
  policy.contribute({
    PolicyDocument: {
      Statement: [
        {
          Sid: "Identity1",
          Effect: "Allow",
          Action: "sts:GetCallerIdentity",
          Resource: "*",
          Condition: { StringNotEquals: { "aws:PrincipalTag/team": "\u00E9" } },
        },
      ],
    },
  });
  const attachment = new LambdaRolePolicyAttachment("iam-role-e2e-attachment", {
    dependencies: { role },
  });
  const attachmentKey = {
    RoleName,
    PolicyArn:
      "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole",
  };
  const boundary = "arn:aws:iam::aws:policy/ReadOnlyAccess";

  afterAll(async () => {
    if (!(await roleExists(RoleName))) return;
    for (const PolicyName of await inlinePolicyNames(RoleName)) {
      await clients.iam.send(
        new iam.DeleteRolePolicyCommand({ RoleName, PolicyName }),
      );
    }
    for (const PolicyArn of await attachedPolicyArns(RoleName)) {
      await clients.iam.send(
        new iam.DetachRolePolicyCommand({ RoleName, PolicyArn }),
      );
    }
    await clients.iam.send(new iam.DeleteRoleCommand({ RoleName }));
  });

  it("creates a role, and reads its defaults", async () => {
    const params = { ...(await role.getParams()), RoleName };
    await role.create(params);

    await expect(role.read!({ RoleName })).resolves.toMatchObject({
      ...params,
      Path: "/",
      Description: "",
      MaxSessionDuration: 3600,
      PermissionsBoundary: null,
    });
    await expect(role.create(params)).rejects.toSatisfy(
      ResourceAlreadyExistsError.is,
    );
  });

  it("updates the role, and sets it back to its defaults", async () => {
    const update = async (changes: object) => {
      await role.update!(
        { RoleName },
        changes as any,
        { RoleName, ...changes } as any,
        {} as any,
      );
      await expect(role.read!({ RoleName })).resolves.toMatchObject(changes);
    };
    await update({
      Description: "tab\tline\n\u00FF",
      MaxSessionDuration: 43200,
      PermissionsBoundary: boundary,
    });
    await update({
      Description: "",
      MaxSessionDuration: 3600,
      PermissionsBoundary: null,
    });
  });

  it("puts, reads and deletes the inline policy", async () => {
    const params = await policy.getParams();
    const key = { RoleName, PolicyName: params.PolicyName };
    await policy.create(params);

    await expect(policy.read!(key)).resolves.toEqual(params);

    await policy.delete(key, {} as any);
    await expect(policy.read!(key)).rejects.toSatisfy(ResourceNotFoundError.is);
    await expect(policy.delete(key, {} as any)).resolves.toBeUndefined();
  });

  it("attaches, reads and detaches the managed policy", async () => {
    await attachment.create(attachmentKey);
    await attachment.create(attachmentKey);

    await expect(attachment.read!(attachmentKey)).resolves.toEqual(
      attachmentKey,
    );

    await attachment.delete(attachmentKey, {} as any);
    await expect(attachment.read!(attachmentKey)).rejects.toSatisfy(
      ResourceNotFoundError.is,
    );
    await expect(
      attachment.delete(attachmentKey, {} as any),
    ).resolves.toBeUndefined();
  });

  it("deletes the role, and creates it again with a path and a boundary", async () => {
    await role.delete({ RoleName }, {} as any);
    await expect(role.read!({ RoleName })).rejects.toSatisfy(
      ResourceNotFoundError.is,
    );
    await expect(role.delete({ RoleName }, {} as any)).resolves.toBeUndefined();

    const params = {
      ...(await role.getParams()),
      RoleName,
      Path: "/ne2e/a+b,c-d.e=f@g_h/",
      PermissionsBoundary: boundary,
    };
    await role.create(params);
    await expect(role.read!({ RoleName })).resolves.toMatchObject(params);
    await role.delete({ RoleName }, {} as any);
  });
});
