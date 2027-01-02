import type { PolicyDocument } from "src/resources/templates/iam.policy";

const allow = (...Action: string[]): PolicyDocument => ({
  Version: "2012-10-17",
  Statement: [
    {
      Sid: "Identity",
      Effect: "Allow",
      Action,
      Resource: "*",
      Condition: { StringEquals: { "aws:PrincipalTag/team": "caf\u00E9 1+1" } },
    },
  ],
});

export const example = (prefix: string) => {
  const config = {
    PolicyName: `${prefix}-policy`,
    Description: "Made by a test",
    PolicyDocument: allow("sts:GetCallerIdentity"),
    Tags: { run: prefix, stage: "one" },
  };
  return {
    config,
    changed: {
      ...config,
      PolicyDocument: allow("sts:GetCallerIdentity", "sts:GetSessionToken"),
      Tags: { run: prefix },
    },
    drift: {
      ...config,
      PolicyDocument: allow("sts:GetSessionToken"),
      Tags: { run: prefix, added: "outside" },
    },
  };
};
