import { Bucket } from "src/resources/s3";

export function example(prefix: string) {
  const bucket = new Bucket("bucket", { config: { Bucket: prefix } });
  const upload = {
    ID: "upload",
    AllowedMethods: ["PUT" as const],
    AllowedOrigins: ["https://example.com"],
    AllowedHeaders: ["content-type"],
    ExposeHeaders: ["ETag"],
    MaxAgeSeconds: 600,
  };
  return {
    dependencies: { bucket },
    config: { Bucket: bucket.outputRef("Bucket"), CORSRules: [upload] },
    changed: {
      Bucket: bucket.outputRef("Bucket"),
      CORSRules: [
        { ...upload, MaxAgeSeconds: 0 },
        // No ID, as S3 doesn't assign one.
        {
          AllowedMethods: ["GET" as const, "HEAD" as const],
          AllowedOrigins: ["*"],
        },
      ],
    },
    // The blueprint saw reads that missed the first rules for about 45 seconds.
    createLag: 55,
    // No `drift`, and no recreate: for up to 46 seconds after a write or a
    // delete outside deploy, a read can return the old rules. Deploy then sees
    // no drift, or refuses to create the rules that it still finds.
    recreate: false,
  };
}
