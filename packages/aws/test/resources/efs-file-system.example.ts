import type { EFSFileSystem } from "src/resources/efs";

type Config = NonNullable<
  ConstructorParameters<typeof EFSFileSystem>[1]
>["config"];

// The file system stays empty, and its throughput is never provisioned, so the
// test is free.
export const example = (prefix: string) => ({
  config: {
    CreationToken: prefix,
    Tags: { Name: prefix, stage: "one" },
  } satisfies Config,
  // Leaves out the throughput, because EFS allows only one change in 24 hours.
  drift: {
    CreationToken: prefix,
    Tags: { Name: prefix, added: "outside" },
  } satisfies Config,
  changed: {
    CreationToken: prefix,
    ThroughputMode: "elastic",
    Tags: { Name: prefix },
  } satisfies Config,
});
