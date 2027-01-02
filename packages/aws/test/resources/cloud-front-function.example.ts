const code = (status: number) =>
  `function handler(event) {\n  return { statusCode: ${status} };\n}\n`;

/** No distribution uses the function, so it never runs. */
export function example(prefix: string) {
  const config = {
    Name: `${prefix}-function`,
    FunctionConfig: {
      Comment: "created",
      Runtime: "cloudfront-js-1.0" as const,
    },
    FunctionCode: code(404),
    Tags: { team: "shop", stage: "test" },
  };
  return {
    config,
    drift: {
      ...config,
      FunctionConfig: { ...config.FunctionConfig, Comment: "drifted" },
      FunctionCode: code(500),
    },
    // Leaves out a tag.
    changed: {
      Name: config.Name,
      FunctionConfig: { Comment: "", Runtime: "cloudfront-js-2.0" as const },
      FunctionCode: code(410),
      Tags: { team: "web" },
    },
  };
}
