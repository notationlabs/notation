export function example(prefix: string) {
  const config = (Tags: Record<string, string>) => ({
    Family: prefix,
    RequiresCompatibilities: ["FARGATE" as const],
    NetworkMode: "awsvpc" as const,
    Cpu: "256",
    Memory: "512",
    ContainerDefinitions: [
      {
        name: "web",
        image: "public.ecr.aws/docker/library/busybox:stable",
        command: ["sleep", "60"],
      },
    ],
    Tags,
  });
  return {
    config: config({ Name: prefix, stage: "one" }),
    drift: config({ Name: prefix, added: "outside" }),
    changed: config({ Name: prefix }),
  };
}
