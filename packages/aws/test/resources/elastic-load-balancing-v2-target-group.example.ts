import { defaultVpc } from "../default-vpc";

const { VpcId } = await defaultVpc();

// A target group without a load balancer is free, and this one has no targets.
export function example(prefix: string) {
  const config = (path: string, HttpCode: string, stage: string) => ({
    TargetGroupName: prefix,
    TargetType: "ip" as const,
    Protocol: "HTTP" as const,
    Port: 8080,
    VpcId,
    HealthCheckPath: path,
    HealthCheckIntervalSeconds: 30,
    Matcher: { HttpCode },
    Tags: { Name: prefix, stage },
  });
  return {
    config: config("/health", "200", "one"),
    drift: config("/outside", "200-399", "outside"),
    changed: config("/ready", "200-299", "two"),
  };
}
