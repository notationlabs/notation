import { httpDialect } from "./http.ts";

/** Drafts calls as HTTP requests, for packages/cloudflare. */
export const cloudflare = httpDialect({
  nulls: true,
  runtimeParams: { account_id: "accountId" },

  // `send` returns the envelope's `result`.
  responsePath(call, path) {
    if (!path.startsWith("result.")) {
      throw new Error(
        `${call.name} returns ${path} outside the envelope's result`,
      );
    }
    return path.slice("result.".length);
  },

  matcher(error, message) {
    if (error.code !== undefined && !/^\d+$/.test(error.code)) {
      throw new Error(
        `The Cloudflare error code ${error.code} is not a number`,
      );
    }
    return {
      ...(error.code !== undefined && { code: Number(error.code) }),
      ...(error.status !== undefined && { status: error.status }),
      ...(message !== undefined && { message }),
    };
  },
});
