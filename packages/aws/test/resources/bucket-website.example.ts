import { Bucket } from "src/resources/s3";

/** The bucket stays private, so the website endpoint answers 403. */
export function example(prefix: string) {
  const bucket = new Bucket("bucket", { config: { Bucket: prefix } });
  const name = bucket.outputRef("Bucket");
  const config = {
    Bucket: name,
    IndexDocument: { Suffix: "index.html" },
    ErrorDocument: { Key: "404.html" },
    RoutingRules: [
      {
        Condition: { KeyPrefixEquals: "old/" },
        Redirect: { ReplaceKeyPrefixWith: "new/", HttpRedirectCode: "301" },
      },
    ],
  };
  return {
    dependencies: { bucket },
    config,
    // Every other field has to go with the index document.
    changed: {
      Bucket: name,
      RedirectAllRequestsTo: {
        HostName: "example.com",
        Protocol: "https" as const,
      },
    },
    drift: {
      Bucket: name,
      RedirectAllRequestsTo: { HostName: "drift.example.com" },
    },
  };
}
