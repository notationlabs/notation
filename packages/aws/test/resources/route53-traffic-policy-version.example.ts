import { TrafficPolicy, trafficPolicyDocument } from "../route53";

export function example(prefix: string) {
  const policy = new TrafficPolicy("policy", { config: { Name: prefix } });
  const version = {
    Id: policy.outputRef("Id"),
    Document: trafficPolicyDocument("192.0.2.2"),
  };
  return {
    dependencies: { policy },
    config: { ...version, Comment: "created" },
    changed: { ...version, Comment: "changed" },
    // Clears the comment. Route 53 then leaves it out of its answers.
    drift: version,
  };
}
