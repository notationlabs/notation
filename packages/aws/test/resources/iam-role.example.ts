const trustPolicy = (Sid: string, indent?: number) =>
  JSON.stringify(
    {
      Version: "2012-10-17",
      Statement: [
        {
          Sid,
          Effect: "Allow",
          Principal: { Service: "lambda.amazonaws.com" },
          Action: "sts:AssumeRole",
        },
      ],
    },
    null,
    indent,
  );

const PermissionsBoundary = {
  PermissionsBoundaryArn: "arn:aws:iam::aws:policy/ReadOnlyAccess",
};

// The role has no policies, so it grants nothing. The boundary only limits it.
export const example = (prefix: string) => {
  const fixed = { RoleName: `${prefix}-role`, Path: "/ne2e/" };
  return {
    config: {
      ...fixed,
      // IAM returns the document without the white space between its tokens, and
      // the second deploy of the test checks that this is no change.
      AssumeRolePolicyDocument: trustPolicy("One", 2),
      Description: "Notation test",
      MaxSessionDuration: 7200,
      PermissionsBoundary,
      Tags: { run: prefix, stage: "one" },
    },
    changed: {
      ...fixed,
      AssumeRolePolicyDocument: trustPolicy("Two", 2),
      MaxSigninSessionDuration: 14400,
      // The same as leaving it out, but the test also checks that it is gone.
      PermissionsBoundary: null,
      Tags: { run: prefix },
    },
    drift: {
      ...fixed,
      // The test reads the drift without this config, so without white space.
      AssumeRolePolicyDocument: trustPolicy("Outside"),
      Description: "Changed outside",
      MaxSigninSessionDuration: 3600,
      PermissionsBoundary,
      Tags: { run: prefix, added: "outside" },
    },
  };
};
