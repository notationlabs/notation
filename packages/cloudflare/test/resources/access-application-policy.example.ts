import {
  AccessApplication,
  AccessApplicationPolicy,
} from "src/resources/access";

export function example(prefix: string) {
  // The test expects this application and its policy to stay unchanged on every
  // later deploy. An infrastructure application takes only its own policies.
  const servers = new AccessApplication("servers", {
    config: {
      AppName: `${prefix}-servers`,
      Type: "infrastructure",
      TargetCriteria: [
        {
          port: 22,
          protocol: "SSH",
          target_attributes: { hostname: [prefix] },
        },
      ],
    },
  });
  new AccessApplicationPolicy("operators", {
    config: {
      AppId: servers.outputRef("AppId"),
      PolicyName: `${prefix}-operators`,
      Precedence: 1,
      Decision: "allow",
      Include: [{ email: { email: "operator@example.com" } }],
      ConnectionRules: { ssh: { usernames: ["root"] } },
    },
  });

  const app = new AccessApplication("app", {
    config: {
      AppName: prefix,
      Type: "self_hosted",
      Destinations: [{ type: "private", hostname: `${prefix}.internal` }],
    },
  });
  const config = {
    AppId: app.outputRef("AppId"),
    PolicyName: prefix,
    Precedence: 10,
    Decision: "allow" as const,
    Include: [{ email: { email: "someone@example.com" } }],
  };
  return {
    config,
    drift: { ...config, Precedence: 30, Decision: "deny" as const },
    changed: {
      ...config,
      PolicyName: `${prefix}-changed`,
      Precedence: 20,
      Include: [{ email_domain: { domain: "Example.com" } }],
      Exclude: [{ ip: { ip: "192.0.2.1" } }],
      SessionDuration: "1h",
    },
  };
}
