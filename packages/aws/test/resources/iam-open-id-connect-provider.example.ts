// With thumbprints, IAM doesn't connect to the issuer, so it needn't exist. No
// role trusts the provider.
const thumbprint = (digit: string) => digit.repeat(40);

export const example = (prefix: string) => {
  const config = {
    Url: `https://${prefix}.example.com/issuer`,
    ClientIDList: ["one", "two"],
    ThumbprintList: [thumbprint("b"), thumbprint("a")],
    Tags: { run: prefix, stage: "one" } as Record<string, string>,
  };
  return {
    config,
    changed: {
      ...config,
      ClientIDList: ["three", "two"],
      ThumbprintList: [thumbprint("c"), thumbprint("a")],
      Tags: { run: prefix },
    },
    drift: {
      ...config,
      ClientIDList: ["two", "four"],
      ThumbprintList: [thumbprint("d")],
      Tags: { run: prefix, added: "outside" },
    },
  };
};
