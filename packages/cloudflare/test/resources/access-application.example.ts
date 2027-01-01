import { AccessApplication, AccessPolicy } from "src/resources/access";

export function example(prefix: string) {
  const host = `${prefix}.${process.env.NOTATION_E2E_CLOUDFLARE_ZONE_NAME}`;
  const policy = (name: string, Decision: "allow" | "deny") =>
    new AccessPolicy(name, {
      config: {
        PolicyName: `${prefix}-${name}`,
        Decision,
        Include: [{ email_domain: { domain: "example.com" } }],
      },
    });
  const staff = policy("staff", "allow").outputRef("PolicyId");
  const blocked = policy("blocked", "deny").outputRef("PolicyId");

  // The test expects each of these to stay unchanged on every later deploy, so
  // it also checks how Cloudflare returns the other types.
  new AccessApplication("saas", {
    config: {
      AppName: `${prefix}-saas`,
      Type: "saas",
      Policies: [staff],
      SamlApp: {
        sp_entity_id: `https://${prefix}.example.com`,
        consumer_service_url: `https://${prefix}.example.com/acs`,
      },
    },
  });
  new AccessApplication("bookmark", {
    config: {
      AppName: `${prefix}-bookmark`,
      Type: "bookmark",
      Domain: `https://${prefix}.example.com/Wiki`,
    },
  });
  new AccessApplication("private", {
    config: {
      AppName: `${prefix}-private`,
      Type: "self_hosted",
      Destinations: [
        {
          type: "private",
          cidr: "198.51.100.0/24",
          port_range: "443",
          l4_protocol: "tcp",
        },
        { type: "private", hostname: `${prefix}.internal` },
      ],
    },
  });

  return {
    config: {
      AppName: prefix,
      Type: "self_hosted" as const,
      Domain: host,
      Policies: [blocked, staff],
    },
    drift: {
      AppName: `${prefix}-drift`,
      Type: "self_hosted" as const,
      Domain: `${host}/drift`,
      Policies: [staff],
      SessionDuration: "1h",
      CorsHeaders: { allow_all_origins: true, allow_all_methods: true },
      SameSiteCookieAttribute: "strict" as const,
      AllowIframe: true,
      EagerRedirectCookieSetting: false,
    },
    changed: {
      AppName: `${prefix}-changed`,
      Type: "self_hosted" as const,
      Domain: `${host}/reports`,
      Destinations: [
        {
          type: "public" as const,
          uri: host,
          overrides: [{ path_pattern: "/health", behavior: "public" as const }],
        },
        { type: "public" as const, uri: `${host}/reports` },
      ],
      Policies: [staff, blocked],
      SessionDuration: "2h45m",
      AppLauncherVisible: false,
      LogoUrl: "https://example.com/Logo.png",
      CustomDenyMessage: "Ask the platform team for access.",
      CorsHeaders: {
        allowed_origins: ["https://example.com"],
        allowed_methods: ["POST" as const, "GET" as const],
        allow_credentials: true,
      },
      ServiceAuth401Redirect: true,
      SameSiteCookieAttribute: "lax" as const,
    },
  };
}
