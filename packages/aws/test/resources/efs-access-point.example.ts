import { EFSFileSystem } from "src/resources/efs";

export function example(prefix: string) {
  const files = new EFSFileSystem("files", {
    config: { CreationToken: prefix, Tags: { Name: prefix } },
  });
  const config = (Tags: Record<string, string>) => ({
    ClientToken: prefix,
    FileSystemId: files.outputRef("FileSystemId"),
    PosixUser: { Uid: 1000, Gid: 1000, SecondaryGids: [1001] },
    RootDirectory: {
      Path: "/uploads",
      CreationInfo: { OwnerUid: 1000, OwnerGid: 1000, Permissions: "750" },
    },
    Tags,
  });
  return {
    dependencies: { files },
    config: config({ Name: prefix, stage: "one" }),
    drift: config({ Name: prefix, added: "outside" }),
    changed: config({ Name: prefix }),
  };
}
