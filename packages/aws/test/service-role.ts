import * as iam from "@aws-sdk/client-iam";
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { clients } from "./e2e";

const TestServiceRole = resource<{
  Key: { RoleName: string };
  CreateParams: { RoleName: string; Service: string; Policies: string[] };
  UpdateParams: {};
  ReadResult: { Arn: string };
}>({
  type: "aws/iam/TestServiceRole",
  provider: "@notation/aws/resources/iam",
  deletes: false,
})
  .defineSchema({
    RoleName: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.string(),
    },
    Service: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.string(),
    },
    Policies: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.array(v.string()),
    },
    Arn: {
      propertyType: "computed",
      presence: "required",
      value: v.string(),
    },
  } as const)
  .defineOperations({
    create: async ({ RoleName, Service, Policies }) => {
      await clients.iam.send(
        new iam.CreateRoleCommand({
          RoleName,
          AssumeRolePolicyDocument: JSON.stringify({
            Version: "2012-10-17",
            Statement: [
              {
                Effect: "Allow",
                Principal: { Service },
                Action: "sts:AssumeRole",
              },
            ],
          }),
        }),
      );
      for (const name of Policies) {
        await clients.iam.send(
          new iam.AttachRolePolicyCommand({
            RoleName,
            PolicyArn: `arn:aws:iam::aws:policy/${name}`,
          }),
        );
      }
    },
    read: async ({ RoleName }) => {
      const role = await found(
        clients.iam.send(new iam.GetRoleCommand({ RoleName })),
      );
      if (!role) throw new ResourceNotFoundError("The role was not found");
      return { RoleName, Arn: role.Role!.Arn! };
    },
    delete: async ({ RoleName }) => {
      const attached = await found(
        clients.iam.send(new iam.ListAttachedRolePoliciesCommand({ RoleName })),
      );
      if (!attached) return;
      for (const { PolicyArn } of attached.AttachedPolicies ?? []) {
        await clients.iam.send(
          new iam.DetachRolePolicyCommand({ RoleName, PolicyArn }),
        );
      }
      await clients.iam.send(new iam.DeleteRoleCommand({ RoleName }));
    },
  });

/**
 * Declares a role that the service can assume, with managed policies of AWS.
 * No resource of this package attaches a managed policy to a role.
 */
export const serviceRole = (
  RoleName: string,
  Service: string,
  Policies: string[] = [],
) => new TestServiceRole(RoleName, { config: { RoleName, Service, Policies } });

async function found<T>(call: Promise<T>): Promise<T | undefined> {
  try {
    return await call;
  } catch (error) {
    if (error instanceof iam.NoSuchEntityException) return undefined;
    throw error;
  }
}
