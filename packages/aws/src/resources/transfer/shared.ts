import * as v from "valibot";

export const serverId = v.pipe(
  v.string(),
  v.regex(
    /^s-[0-9a-f]{17}$/,
    "Expected the ID of a server, such as s-0123456789abcdef0",
  ),
);

export const roleArn = v.pipe(
  v.string(),
  v.maxLength(2048),
  v.regex(/^arn:.*role\/\S+$/, "Expected the ARN of an IAM role"),
);
