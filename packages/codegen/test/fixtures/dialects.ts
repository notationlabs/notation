import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { loadDialect } from "../../src/write.ts";

// The tests load the providers' dialects at runtime. A static import would
// make tsc here follow the providers' `src/` path alias.
const packages = fileURLToPath(new URL("../../../", import.meta.url));

export const cloudflare = loadDialect(path.join(packages, "cloudflare"));
export const aws = loadDialect(path.join(packages, "aws"));
