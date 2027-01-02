import type { PolicyDocument } from "src/resources/templates/iam.policy";

/** A document that grants nothing, so a test never gives anyone access. */
export const deny = (...Action: string[]): PolicyDocument => ({
  Version: "2012-10-17",
  Statement: [{ Effect: "Deny", Action, Resource: "*" }],
});

/** The config of an `IAMPolicy` that grants nothing. */
export const denyPolicy = (PolicyName: string) => ({
  PolicyName,
  PolicyDocument: deny("iam:GetUser"),
});
