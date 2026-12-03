import type { Dialect } from "../dialect.ts";
import { aws } from "./aws.ts";
import { cloudflare } from "./cloudflare.ts";

/** The dialect of each provider package, by the package's directory. */
export const dialects: Record<string, Dialect> = { aws, cloudflare };
