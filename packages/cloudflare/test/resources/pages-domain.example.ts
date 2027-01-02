import { PagesProject } from "src/resources/pages";

// The hostnames have no DNS record, so Cloudflare never serves the domain.
export const example = (prefix: string) => {
  const site = new PagesProject("site", {
    config: { ProjectName: `${prefix}-site`, ProductionBranch: "main" },
  });
  const zone = process.env.NOTATION_E2E_CLOUDFLARE_ZONE_NAME;
  const config = {
    ProjectName: `${prefix}-site`,
    DomainName: `${prefix}-pages.${zone}`,
  };
  return {
    dependencies: { site },
    config,
    changed: { ...config, DomainName: `${prefix}-other.${zone}` },
    refusesReplace: "would detach the domain",
  };
};
