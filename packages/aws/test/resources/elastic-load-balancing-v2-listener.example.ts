import { emptyTargetGroup, internalBalancer } from "../balancer";

export function example(prefix: string) {
  const balancer = internalBalancer(prefix);
  const target = emptyTargetGroup(prefix);
  const fixed = {
    LoadBalancerArn: balancer.outputRef("LoadBalancerArn"),
    Protocol: "HTTP" as const,
  };
  const forward = {
    Type: "forward" as const,
    TargetGroupArn: target.outputRef("TargetGroupArn"),
  };
  return {
    dependencies: { balancer, target },
    config: {
      ...fixed,
      Port: 80,
      DefaultActions: [
        {
          Type: "redirect" as const,
          RedirectConfig: {
            Protocol: "HTTPS",
            Port: "443",
            StatusCode: "HTTP_301" as const,
          },
        },
      ],
      Tags: { Name: prefix, stage: "one" },
    },
    changed: {
      ...fixed,
      Port: 8080,
      DefaultActions: [forward],
      Tags: { Name: prefix, stage: "two" },
    },
    drift: {
      ...fixed,
      Port: 8081,
      DefaultActions: [
        {
          Type: "fixed-response" as const,
          FixedResponseConfig: {
            StatusCode: "503",
            ContentType: "text/plain",
            MessageBody: "Set outside",
          },
        },
      ],
      Tags: { Name: prefix, added: "outside" },
    },
    timeout: 300,
  };
}
