import { KinesisStream } from "src/resources/kinesis";

export function example(prefix: string) {
  const stream = new KinesisStream("stream", {
    config: {
      StreamName: prefix,
      StreamModeDetails: { StreamMode: "PROVISIONED" },
      ShardCount: 1,
    },
  });
  const fixed = {
    StreamARN: stream.outputRef("StreamARN"),
    ConsumerName: prefix,
  };
  return {
    dependencies: { stream },
    config: { ...fixed, Tags: { stage: "one", kind: "consumer" } },
    changed: { ...fixed, Tags: { stage: "two" } },
    drift: { ...fixed, Tags: { added: "outside" } },
    timeout: 300,
  };
}
