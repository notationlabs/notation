import { Topic } from "src/resources/sns";

/** Gives access to the account of the test itself, which already has it. */
export function example(prefix: string) {
  const topic = new Topic("topic");
  const allow = (...ActionName: string[]) => ({
    TopicArn: topic.outputRef("TopicArn"),
    Label: prefix,
    AWSAccountId: topic
      .outputRef("TopicArn")
      .map((arn) => [arn.split(":")[4]!]),
    ActionName,
  });
  return {
    dependencies: { topic },
    // SNS returns a list with one entry as a string.
    config: allow("Publish"),
    changed: allow("Subscribe", "Publish"),
    drift: allow("Receive"),
  };
}
