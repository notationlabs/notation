import * as iam from "@aws-sdk/client-iam";
import * as lambda from "@aws-sdk/client-lambda";
import { expect, it } from "vitest";
import {
  attachedPolicyArns,
  clients,
  describeE2e,
  functionsWithPrefix,
  inlinePolicyNames,
  logGroupsWithPrefix,
  roleNameOf,
  rolesWithPrefix,
  useProject,
} from "../e2e";

// The trust policy that the provider sets, with its Sid changed. Deploy
// updates drift in the trust policy in place.
const driftedTrustPolicy = JSON.stringify({
  Version: "2012-10-17",
  Statement: [
    {
      Sid: "Drifted",
      Effect: "Allow",
      Principal: { Service: "lambda.amazonaws.com" },
      Action: "sts:AssumeRole",
    },
  ],
});

describeE2e("LambdaIamRole", () => {
  const project = useProject();
  let functionName: string;
  let roleName: string;

  async function functionRole(): Promise<string> {
    const config = await clients.lambda.send(
      new lambda.GetFunctionConfigurationCommand({
        FunctionName: functionName,
      }),
    );
    return roleNameOf(config.Role!);
  }

  async function expectRoleWithPolicies(role: string) {
    expect(await inlinePolicyNames(role)).toEqual(["fn-role-policy"]);
    expect(await attachedPolicyArns(role)).toEqual([]);
  }

  it("creates a function with a role that has only an inline policy", async () => {
    project.write(
      "runtime/fn.ts",
      `
      import { $lambda, type LambdaHandler } from "@notation/aws/lambda";

      export const lambda = $lambda({
        id: "fn",
        policy: () => [
          { Effect: "Allow", Action: "sts:GetCallerIdentity", Resource: "*" },
        ],
      });

      export const handler: LambdaHandler<typeof lambda> = async () => "ok";
      `,
    );
    project.write("infra/main.ts", `import "../runtime/fn";`);
    await project.notation("deploy");

    const functions = await functionsWithPrefix(project.scope);
    expect(functions).toHaveLength(1);
    functionName = functions[0]!;
    roleName = await functionRole();
    expect(await rolesWithPrefix(project.scope)).toEqual([roleName]);
    await expectRoleWithPolicies(roleName);
  });

  it("sets the trust policy back in place when it drifts, and keeps the role, the function and the policy", async () => {
    await clients.iam.send(
      new iam.UpdateAssumeRolePolicyCommand({
        RoleName: roleName,
        PolicyDocument: driftedTrustPolicy,
      }),
    );
    await project.notation("deploy");

    expect(await functionRole()).toBe(roleName);
    expect(await functionsWithPrefix(project.scope)).toEqual([functionName]);
    expect(await rolesWithPrefix(project.scope)).toEqual([roleName]);
    await expectRoleWithPolicies(roleName);
    const { Role } = await clients.iam.send(
      new iam.GetRoleCommand({ RoleName: roleName }),
    );
    const trustPolicy = JSON.parse(
      decodeURIComponent(Role!.AssumeRolePolicyDocument!),
    );
    expect(trustPolicy.Statement[0].Sid).toBe("AllowAssumeRole");
  });

  it("destroys the function, its role and its log group", async () => {
    await project.notation("destroy");

    expect(await functionsWithPrefix(project.scope)).toEqual([]);
    expect(await rolesWithPrefix(project.scope)).toEqual([]);
    expect(await logGroupsWithPrefix(`/aws/lambda/${project.scope}`)).toEqual(
      [],
    );
  });
});
