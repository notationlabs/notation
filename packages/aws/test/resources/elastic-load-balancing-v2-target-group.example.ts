import { defaultVpc } from "../default-vpc";

const { VpcId } = await defaultVpc();

// A target group without a load balancer is free, and this one has no targets.
export function example(prefix: string) {
  const config = (
    path: string,
    HttpCode: string,
    stage: string,
    delay: string,
    sticky: string,
  ) => ({
    TargetGroupName: prefix,
    TargetType: "ip" as const,
    Protocol: "HTTP" as const,
    Port: 8080,
    VpcId,
    HealthCheckPath: path,
    HealthCheckIntervalSeconds: 30,
    Matcher: { HttpCode },
    Attributes: {
      "deregistration_delay.timeout_seconds": delay,
      "stickiness.enabled": sticky,
      "stickiness.type": "lb_cookie",
      "stickiness.lb_cookie.duration_seconds": "3600",
    },
    Tags: { Name: prefix, stage },
  });
  return {
    config: config("/health", "200", "one", "30", "true"),
    drift: config("/outside", "200-399", "outside", "90", "false"),
    changed: config("/ready", "200-299", "two", "60", "false"),
  };
}
