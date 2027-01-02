import { emptyTargetGroup, httpListener, internalBalancer } from "../balancer";

export function example(prefix: string) {
  const balancer = internalBalancer(prefix);
  const target = emptyTargetGroup(prefix);
  const listener = httpListener(balancer);
  const ListenerArn = listener.outputRef("ListenerArn");
  const path = (...Values: string[]) => ({
    Field: "path-pattern" as const,
    PathPatternConfig: { Values },
  });
  const answer = (StatusCode: string) => ({
    Type: "fixed-response" as const,
    FixedResponseConfig: { StatusCode, ContentType: "text/plain" },
  });
  return {
    dependencies: { balancer, target, listener },
    config: {
      ListenerArn,
      Priority: 10,
      Conditions: [path("/one/*")],
      Actions: [answer("200")],
      Tags: { Name: prefix, stage: "one" },
    },
    changed: {
      ListenerArn,
      Priority: 20,
      Conditions: [
        path("/two/*", "/three"),
        {
          Field: "host-header" as const,
          HostHeaderConfig: { Values: ["shop.example.com"] },
        },
      ],
      Actions: [
        {
          Type: "forward" as const,
          TargetGroupArn: target.outputRef("TargetGroupArn"),
        },
      ],
      Tags: { Name: prefix, stage: "two" },
    },
    drift: {
      ListenerArn,
      Priority: 30,
      Conditions: [path("/outside")],
      Actions: [answer("503")],
      Tags: { Name: prefix, added: "outside" },
    },
    timeout: 300,
  };
}
