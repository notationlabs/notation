import { generateKeyPairSync } from "node:crypto";
import {
  CloudFrontPublicKey,
  type CloudFrontPublicKeyInstance,
} from "src/resources/cloudfront";

const names = ["one", "two", "three", "four"] as const;

// Each deploy declares the same keys again, because a public key can't change.
const pem = names.map(() =>
  generateKeyPairSync("ec", { namedCurve: "P-256" })
    .publicKey.export({ type: "spki", format: "pem" })
    .toString(),
);

export function example(prefix: string) {
  const [one, two, three, four] = names.map(
    (name, i) =>
      new CloudFrontPublicKey(name, {
        config: {
          CallerReference: `${prefix}-${name}`,
          Name: `${prefix}-${name}`,
          EncodedKey: pem[i]!,
        },
      }),
  ) as [
    CloudFrontPublicKeyInstance,
    CloudFrontPublicKeyInstance,
    CloudFrontPublicKeyInstance,
    CloudFrontPublicKeyInstance,
  ];
  const ids = (...keys: CloudFrontPublicKeyInstance[]) =>
    keys.map((key) => key.outputRef("Id"));
  return {
    dependencies: { one, two, three, four },
    config: {
      Name: `${prefix}-group`,
      Items: ids(one, two, three),
      Comment: "created",
    },
    drift: {
      Name: `${prefix}-group`,
      Items: ids(one),
      Comment: "drifted",
    },
    // Renames the group, replaces a key and leaves out the comment. CloudFront
    // returns the keys in an order of its own, so it can't return both this
    // order of the second and third key and that of `config`.
    changed: {
      Name: `${prefix}-group-renamed`,
      Items: ids(four, three, two),
    },
  };
}
