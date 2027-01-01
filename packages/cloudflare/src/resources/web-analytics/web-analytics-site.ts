// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import type { ListSitesOutput } from "@notation/blueprints-cloudflare/web-analytics";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { webAnalytics } from "src/api/web-analytics";
import { refuseReplace } from "src/resources/refuse-replace";

export type WebAnalyticsSiteKey = {
  AccountId: string;
  SiteTag: string;
};

export type WebAnalyticsSiteUpdateParams = {
  Host?: string;
  AutoInstall?: boolean;
};

export type WebAnalyticsSiteCreateParams = WebAnalyticsSiteUpdateParams & {
  AccountId: string;
  ZoneTag?: string;
};

export type WebAnalyticsSiteSchema = {
  Key: WebAnalyticsSiteKey;
  CreateParams: WebAnalyticsSiteCreateParams;
  UpdateParams: WebAnalyticsSiteUpdateParams;
  ReadResult: {
    /** The public token that the snippet sends with each measurement. */
    SiteToken?: string;
    /** The HTML that loads the beacon on a page. */
    Snippet?: string;
  };
};

const webAnalyticsSite = resource<WebAnalyticsSiteSchema>({
  type: "cloudflare/web-analytics/WebAnalyticsSite",
  provider: "@notation/cloudflare/resources",
  deletes: "site token and analytics",
});

const webAnalyticsSiteSchema = webAnalyticsSite.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: () =>
      "A Web Analytics site can't move to another account. Replacing it would delete its token and analytics. Restore CLOUDFLARE_ACCOUNT_ID or deploy to another stage.",
    value: v.string(),
  },
  SiteTag: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  SiteToken: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
  Snippet: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
  /**
   * The lowercase hostname of a website that Cloudflare doesn't proxy. Add the
   * `Snippet` to its pages. Deploy can't detect drift in the hostname, because
   * the blueprint says that Cloudflare never returns it.
   */
  Host: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.string(),
      v.regex(
        /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/,
        "Host must be a lowercase hostname, such as www.example.com, without a scheme, a port, a path or a wildcard.",
      ),
    ),
  },
  /** The ID of the Cloudflare zone of a website that Cloudflare proxies. */
  ZoneTag: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    rejectReplace: () =>
      "A Web Analytics site can't change its zone, or change between Host and ZoneTag. Replacing it would delete its token and analytics. Declare another site with a new resource ID instead.",
    value: v.pipe(v.string(), v.minLength(1)),
  },
  /**
   * Whether Cloudflare adds the snippet to the pages of the zone. Needs
   * `ZoneTag`.
   */
  AutoInstall: {
    propertyType: "param",
    presence: "optional",
    default: false,
    value: v.boolean(),
  },
} as const);

const keyRequest = (key: WebAnalyticsSiteKey) => ({
  account_id: key.AccountId,
  site_id: key.SiteTag,
});

async function listSites(account: string): Promise<ListSitesOutput["result"]> {
  const sites: ListSitesOutput["result"] = [];
  for (let page = 1; ; page++) {
    try {
      const { result, result_info } = await webAnalytics.listSites({
        account_id: account,
        order_by: "created",
        page,
        per_page: 100,
      });
      sites.push(...result);
      // Cloudflare may return fewer sites than `per_page` asks for, so a short
      // page isn't necessarily the last.
      if (!result.length || page >= (result_info?.total_pages ?? Infinity)) {
        return sites;
      }
    } catch (error) {
      throw mapToStandardError(error);
    }
  }
}

const existingSiteMessage = (siteTag: string | undefined) =>
  `The Cloudflare account already has this Web Analytics site, with the site tag ${siteTag}. Deploy doesn't take it over, because a later destroy would delete its analytics. Cloudflare may have made the site for the zone, or an earlier deploy may have stopped while it created the site. Delete the site in Cloudflare only if you don't need its analytics, then deploy again.`;

/** Cloudflare answers with a 404 for a site that doesn't exist. */
const isMissing = (error: unknown) => errorMetadata(error)?.status === 404;

/**
 * A website that Cloudflare Web Analytics measures. Set `Host` for a website
 * that Cloudflare doesn't proxy, or `ZoneTag` for one that it does.
 *
 * Leaves out `enabled` and `lite`. Create doesn't accept them, and the blueprint
 * doesn't say how to read them back or what an update without them does.
 *
 * Follows the blueprint `cloudflare/web-analytics/site` at version 1.0.0.
 */
export const WebAnalyticsSite = webAnalyticsSiteSchema.defineOperations({
  // There is no `find`, because deploy takes over whatever it returns. The
  // blueprint doesn't say if a second create for a zone fails, makes another
  // site or returns the existing one. Deleting that one would delete analytics
  // that deploy didn't create, so create accepts only a site tag that is new.
  create: async (params) => {
    const existing = await listSites(params.AccountId);
    const sameZone =
      params.ZoneTag &&
      existing.find((site) => site.ruleset?.zone_tag === params.ZoneTag);
    if (sameZone) throw new Error(existingSiteMessage(sameZone.site_tag));

    let siteTag: string | undefined;
    try {
      const site = await webAnalytics.createSite({
        account_id: params.AccountId,
        host: params.Host,
        zone_tag: params.ZoneTag,
        auto_install: params.AutoInstall ?? false,
      });
      siteTag = site?.site_tag;
    } catch (error) {
      const known = matchError(error, webAnalytics.createSite);
      throw mapToStandardCreateError(error, { known });
    }
    if (!siteTag) {
      throw new Error(
        "Create did not return SiteTag. Check the Web Analytics sites of the account before you deploy again.",
      );
    }
    if (existing.some((site) => site.site_tag === siteTag)) {
      throw new Error(existingSiteMessage(siteTag));
    }
    return { SiteTag: siteTag };
  },

  // The read leaves out the zone. It is immutable, so a difference from the
  // config would plan a replace.
  read: async (key) => {
    try {
      const site = await webAnalytics.getSite(keyRequest(key));
      return {
        ...key,
        SiteToken: site.site_token,
        Snippet: site.snippet,
        AutoInstall: site.auto_install,
      };
    } catch (error) {
      if (isMissing(error)) {
        throw new ResourceNotFoundError("Web Analytics site was not found");
      }
      const known = matchError(error, webAnalytics.getSite);
      throw mapToStandardError(error, { known });
    }
  },

  // Sends the unchanged params too, because the blueprint doesn't say if the
  // PUT keeps a field that it leaves out.
  update: async (key, _patch, params) => {
    try {
      await webAnalytics.updateSite({
        ...keyRequest(key),
        host: params.Host,
        zone_tag: params.ZoneTag,
        auto_install: params.AutoInstall ?? false,
      });
    } catch (error) {
      const known = matchError(error, webAnalytics.updateSite);
      throw mapToStandardError(error, { known });
    }
  },

  delete: async (key) => {
    try {
      await webAnalytics.deleteSite(keyRequest(key));
    } catch (error) {
      if (isMissing(error)) return;
      const known = matchError(error, webAnalytics.deleteSite);
      throw mapToStandardError(error, { known });
    }
  },

  rejectChange: refuseReplace(
    "Replacing this Web Analytics site would delete its token and analytics. Pages with the old snippet would no longer be measured.",
  ),

  deriveParams: ({ config }) => {
    if ((config.Host === undefined) === (config.ZoneTag === undefined)) {
      throw new Error(
        "A Web Analytics site needs either Host, for a website that Cloudflare doesn't proxy, or ZoneTag, for one that it does.",
      );
    }
    if (config.Host !== undefined && config.AutoInstall === true) {
      throw new Error(
        "AutoInstall needs ZoneTag. Cloudflare can add the snippet only to a website that it proxies. Remove AutoInstall, and add the Snippet output to your pages.",
      );
    }
    return { AccountId: accountId() };
  },
});

export type WebAnalyticsSiteInstance = InstanceType<typeof WebAnalyticsSite>;
