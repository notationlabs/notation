import type { Dialect } from "../dialect.ts";
import { httpCall, httpShared } from "./http.ts";

/** Drafts calls as HTTP requests, for packages/cloudflare. */
export const cloudflare: Dialect = {
  runtime: "src/api/operation",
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
    return {
      ...(error.code !== undefined && { code: Number(error.code) }),
      ...(error.status !== undefined && { status: error.status }),
      ...(message !== undefined && { message }),
    };
  },

  shared: httpShared,
  call: httpCall,
};
