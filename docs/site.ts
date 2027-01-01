import { existsSync, readdirSync, readFileSync } from "node:fs";
import type { DocsSite } from "@notation/docs";

const root = new URL(".", import.meta.url);

export const deploy = {
  slug: "deploy",
  label: "Deploy",
  root,
  defaultSlug: "core/introduction",
  version: { packageJson: "packages/core/package.json" },
  languages: [
    { slug: "typescript", label: "TypeScript" },
    { slug: "blood", label: "Blood", contentDirectory: "../blood/docs" },
  ],
  categories: [
    {
      label: "Core",
      slug: "core",
      sections: [
        {
          heading: "Getting Started",
          icon: "rocket",
          links: [
            { label: "Introduction", slug: "core/introduction" },
            { label: "Quickstart", slug: "core/quickstart" },
            {
              label: "Moving to Blood",
              slug: "core/moving-to-blood",
              labelByLanguage: { blood: "Moving from TypeScript" },
              slugByLanguage: { blood: "core/moving-from-typescript" },
            },
          ],
        },
        {
          heading: "Authoring Code",
          icon: "cpu",
          links: [
            { label: "Project Config", slug: "core/project-config" },
            { label: "Modules", slug: "core/modules" },
            { label: "Declarations", slug: "core/declarations" },
            { label: "Types", slug: "core/types" },
          ],
        },
        {
          heading: "Resources",
          icon: "layers",
          links: [
            { label: "Resources", slug: "core/resources" },
            { label: "Physical Names", slug: "core/physical-names" },
            {
              label: "Resource Wiring",
              slug: "core/outputs-and-contributions",
            },
            { label: "Secrets", slug: "core/secrets" },
          ],
        },
        {
          heading: "Reconciler",
          icon: "database",
          links: [
            { label: "Reconciliation", slug: "core/reconciliation" },
            { label: "Recovery", slug: "core/recovery" },
            { label: "State", slug: "core/state" },
          ],
        },
      ],
    },
    {
      label: "CLI",
      slug: "cli",
      sections: [
        {
          heading: "Overview",
          icon: "terminal",
          links: [{ label: "Overview", slug: "cli/overview" }],
        },
        {
          heading: "Deploy",
          icon: "cloud",
          links: [
            { label: "notation deploy", slug: "cli/deploy" },
            { label: "notation plan", slug: "cli/plan" },
            { label: "notation status", slug: "cli/status" },
            { label: "notation state deploy", slug: "cli/state-deploy" },
            { label: "notation destroy", slug: "cli/destroy" },
          ],
        },
        {
          heading: "Develop",
          icon: "cpu",
          links: [
            { label: "notation watch", slug: "cli/watch" },
            { label: "notation compile", slug: "cli/compile" },
            {
              label: "Testing Locally",
              slug: "cli/testing",
              labelByLanguage: { blood: "sim" },
              slugByLanguage: { blood: "cli/sim" },
            },
          ],
        },
        {
          heading: "Inspect",
          icon: "layers",
          links: [
            { label: "notation dashboard", slug: "cli/dashboard" },
            { label: "notation viz", slug: "cli/viz" },
            { label: "notation graph", slug: "cli/graph" },
          ],
        },
      ],
    },
    {
      label: "Authoring",
      slug: "authoring",
      sections: [
        {
          heading: "Resource SDK",
          icon: "layers",
          links: [
            { label: "Resources", slug: "authoring/resources" },
            {
              label: "Credential Sources",
              slug: "authoring/credential-sources",
            },
          ],
        },
        {
          heading: "Build SDK",
          icon: "cpu",
          links: [
            { label: "Bundles", slug: "authoring/bundles" },
            {
              label: "Compiler Marks",
              slug: "authoring/compiler",
              labelByLanguage: { blood: "Handler Derives" },
            },
          ],
        },
      ],
    },
    {
      label: "Reference",
      slug: "reference",
      sections: [
        {
          heading: "Core",
          icon: "layers",
          links: [
            { label: "Project Config", slug: "reference/project-config" },
            { label: "Module Boundaries", slug: "reference/module-boundaries" },
            { label: "References", slug: "reference/references" },
            { label: "Type System", slug: "reference/type-system" },
            { label: "Physical Names", slug: "reference/physical-names" },
          ],
        },
        {
          heading: "CLI",
          icon: "terminal",
          links: [
            { label: "CLI Flags", slug: "reference/cli-flags" },
            { label: "Plan Schema", slug: "reference/plan-schema" },
            { label: "Embedded Runtime", slug: "reference/embedded-runtime" },
          ],
        },
        {
          heading: "Authoring SDK",
          icon: "cpu",
          links: [
            { label: "Resource SDK", slug: "reference/resource-sdk" },
            { label: "Credential SDK", slug: "reference/credential-sdk" },
            { label: "Bundles SDK", slug: "reference/bundles-sdk" },
            {
              label: "Compiler Marks",
              slug: "reference/compiler-marks",
              labelByLanguage: { blood: "Derive Attributes" },
            },
          ],
        },
      ],
    },
    {
      label: "Internals",
      slug: "internals",
      private: true,
      sections: [
        {
          heading: "Overview",
          icon: "layers",
          links: [{ label: "Architecture", slug: "internals/architecture" }],
        },
        {
          heading: "Compiler",
          icon: "cpu",
          links: [
            { label: "Module Analysis", slug: "internals/module-analysis" },
            {
              label: "Transforms",
              slug: "internals/transforms",
              labelByLanguage: { blood: "Generated Programs" },
            },
            {
              label: "Bundle Cache",
              slug: "internals/bundle-cache",
              labelByLanguage: { blood: "Build Artifacts" },
            },
          ],
        },
        {
          heading: "Resources",
          icon: "layers",
          links: [
            { label: "Resource Graph", slug: "internals/resource-graph" },
            { label: "References", slug: "internals/references" },
            { label: "Contributions", slug: "internals/contributions" },
            { label: "Validation", slug: "internals/validation" },
            { label: "Physical Names", slug: "internals/physical-names" },
          ],
        },
        {
          heading: "Reconciler",
          icon: "cpu",
          links: [
            { label: "Planner", slug: "internals/planner" },
            { label: "Durable Execution", slug: "internals/durable-execution" },
            { label: "Recovery", slug: "internals/recovery" },
          ],
        },
        {
          heading: "Storage",
          icon: "database",
          links: [
            { label: "State Store", slug: "internals/state-store" },
            { label: "Secrets Engine", slug: "internals/secrets-engine" },
          ],
        },
        {
          heading: "Tooling",
          icon: "terminal",
          links: [
            { label: "Watch Runner", slug: "internals/watch-runner" },
            { label: "Event Protocol", slug: "internals/protocol" },
          ],
        },
        {
          heading: "Providers",
          icon: "cloud",
          links: [
            { label: "AWS Internals", slug: "internals/aws-internals" },
            {
              label: "Cloudflare Internals",
              slug: "internals/cloudflare-internals",
            },
            {
              label: "Infisical Internals",
              slug: "internals/infisical-internals",
            },
            {
              label: "1Password Internals",
              slug: "internals/1password-internals",
            },
          ],
        },
      ],
    },
    {
      label: "AWS",
      slug: "aws",
      divider: true,
      sections: [
        {
          heading: "Getting Started",
          icon: "rocket",
          links: [{ label: "Overview", slug: "providers/aws/overview" }],
        },
        {
          heading: "Compute",
          icon: "cpu",
          links: [{ label: "Lambda", slug: "providers/aws/lambda" }],
        },
        {
          heading: "APIs",
          icon: "cloud",
          links: [{ label: "API Gateway", slug: "providers/aws/api-gateway" }],
        },
        {
          heading: "Storage",
          icon: "database",
          links: [
            { label: "DynamoDB", slug: "providers/aws/dynamodb" },
            { label: "S3", slug: "providers/aws/s3" },
          ],
        },
        {
          heading: "Messaging",
          icon: "layers",
          links: [
            { label: "SQS", slug: "providers/aws/sqs" },
            { label: "SNS", slug: "providers/aws/sns" },
            { label: "EventBridge", slug: "providers/aws/event-bridge" },
            {
              label: "EventBridge Scheduler",
              slug: "providers/aws/scheduler",
            },
          ],
        },
      ],
    },
    {
      label: "Cloudflare",
      slug: "cloudflare",
      sections: [
        {
          heading: "Getting Started",
          icon: "rocket",
          links: [{ label: "Overview", slug: "providers/cloudflare/overview" }],
        },
        {
          heading: "Compute",
          icon: "cpu",
          links: [
            { label: "Workers", slug: "providers/cloudflare/workers" },
            {
              label: "Durable Objects",
              slug: "providers/cloudflare/durable-objects",
            },
            { label: "Containers", slug: "providers/cloudflare/containers" },
            { label: "Workflows", slug: "providers/cloudflare/workflows" },
            { label: "Pages", slug: "providers/cloudflare/pages" },
            { label: "Flagship", slug: "providers/cloudflare/flagship" },
            { label: "AI Gateway", slug: "providers/cloudflare/ai-gateway" },
            { label: "AI Search", slug: "providers/cloudflare/ai-search" },
          ],
        },
        {
          heading: "Storage",
          icon: "database",
          links: [
            { label: "Artifacts", slug: "providers/cloudflare/artifacts" },
            { label: "D1", slug: "providers/cloudflare/d1" },
            { label: "KV", slug: "providers/cloudflare/kv" },
            { label: "Pipelines", slug: "providers/cloudflare/pipelines" },
            { label: "Queues", slug: "providers/cloudflare/queues" },
            { label: "R2", slug: "providers/cloudflare/r2" },
            { label: "Vectorize", slug: "providers/cloudflare/vectorize" },
          ],
        },
        {
          heading: "Media",
          icon: "cloud",
          links: [
            { label: "Media over QUIC", slug: "providers/cloudflare/moq" },
            { label: "Realtime", slug: "providers/cloudflare/realtime" },
            { label: "Stream", slug: "providers/cloudflare/stream" },
          ],
        },
        {
          heading: "Networking",
          icon: "cloud",
          links: [
            { label: "Addressing", slug: "providers/cloudflare/addressing" },
            {
              label: "Custom Pages",
              slug: "providers/cloudflare/custom-pages",
            },
            { label: "DNS", slug: "providers/cloudflare/dns" },
            {
              label: "DNS Firewall",
              slug: "providers/cloudflare/dns-firewall",
            },
            {
              label: "Email Routing",
              slug: "providers/cloudflare/email-routing",
            },
            {
              label: "Load Balancers",
              slug: "providers/cloudflare/load-balancers",
            },
            {
              label: "Magic Transit",
              slug: "providers/cloudflare/magic-transit",
            },
            { label: "Page Rules", slug: "providers/cloudflare/page-rules" },
            {
              label: "Secondary DNS",
              slug: "providers/cloudflare/secondary-dns",
            },
            {
              label: "Smart Shield",
              slug: "providers/cloudflare/smart-shield",
            },
            { label: "Tunnels", slug: "providers/cloudflare/tunnels" },
            {
              label: "Waiting Rooms",
              slug: "providers/cloudflare/waiting-rooms",
            },
            {
              label: "Web Analytics",
              slug: "providers/cloudflare/web-analytics",
            },
            {
              label: "Web3",
              slug: "providers/cloudflare/web3",
            },
          ],
        },
        {
          heading: "Security",
          icon: "layers",
          links: [
            { label: "Access", slug: "providers/cloudflare/access" },
            { label: "Accounts", slug: "providers/cloudflare/accounts" },
            {
              label: "API Shield",
              slug: "providers/cloudflare/api-shield",
            },
            {
              label: "Cloudforce One",
              slug: "providers/cloudflare/cloudforce-one",
            },
            {
              label: "Data Localization",
              slug: "providers/cloudflare/data-localization",
            },
            { label: "Data Loss Prevention", slug: "providers/cloudflare/dlp" },
            { label: "Devices", slug: "providers/cloudflare/devices" },
            {
              label: "Digital Experience",
              slug: "providers/cloudflare/digital-experience",
            },
            {
              label: "Email Security",
              slug: "providers/cloudflare/email-security",
            },
            { label: "Firewall", slug: "providers/cloudflare/firewall" },
            { label: "Gateway", slug: "providers/cloudflare/gateway" },
            {
              label: "Infrastructure Targets",
              slug: "providers/cloudflare/infrastructure-targets",
            },
            { label: "Lists", slug: "providers/cloudflare/lists" },
            { label: "Secrets", slug: "providers/cloudflare/secrets" },
            { label: "SSL", slug: "providers/cloudflare/ssl" },
            {
              label: "Threat Intelligence",
              slug: "providers/cloudflare/intel",
            },
            { label: "Turnstile", slug: "providers/cloudflare/turnstile" },
            {
              label: "Vulnerability Scanner",
              slug: "providers/cloudflare/vulnerability-scanner",
            },
          ],
        },
      ],
    },
    {
      label: "Secret Providers",
      slug: "secret-providers",
      sections: [
        {
          heading: "Secret Providers",
          icon: "database",
          links: [
            { label: "Infisical", slug: "providers/infisical/sources" },
            { label: "1Password", slug: "providers/1password/sources" },
          ],
        },
      ],
    },
  ],
} satisfies DocsSite;

// Adds the other providers that have an overview, after the ones above.
const providers = new URL("providers/", root);
const categories: { label: string; slug: string; sections: object[] }[] =
  deploy.categories;
for (const slug of readdirSync(providers).sort()) {
  const overview = new URL(`${slug}/overview.md`, providers);
  if (!existsSync(overview) || categories.some((c) => c.slug === slug)) {
    continue;
  }
  const secrets = categories.findIndex((c) => c.slug === "secret-providers");
  categories.splice(secrets, 0, {
    label: titleOf(overview),
    slug,
    sections: [
      {
        heading: "Getting Started",
        icon: "rocket",
        links: [{ label: "Overview", slug: `providers/${slug}/overview` }],
      },
    ],
  });
}

// Links the service pages that the sections above leave out, by their title. A
// new service then needs no edit here, where changes that add services at the
// same time would conflict.
for (const { slug: provider } of categories.filter(({ slug }) =>
  existsSync(new URL(`${slug}/overview.md`, providers)),
)) {
  const dir = new URL(`providers/${provider}/`, root);
  const linked = JSON.stringify(deploy);
  const links = readdirSync(dir)
    .filter((file) => file.endsWith(".md"))
    .map((file) => ({
      label: titleOf(new URL(file, dir)),
      slug: `providers/${provider}/${file.slice(0, -3)}`,
    }))
    .filter(({ slug }) => !linked.includes(`"${slug}"`))
    .sort((a, b) => a.label.localeCompare(b.label));
  if (links.length) {
    categories
      .find(({ slug }) => slug === provider)!
      .sections.push({
        heading: "Other Services",
        icon: "cloud",
        links,
      });
  }
}

function titleOf(page: URL): string {
  return /^# (.+)$/m.exec(readFileSync(page, "utf8"))![1]!;
}
