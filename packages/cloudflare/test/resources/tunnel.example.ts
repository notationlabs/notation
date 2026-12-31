import { randomBytes } from "node:crypto";

// Each deploy evaluates the example again and needs the same secrets.
const secret = randomBytes(32).toString("base64");
const rotated = randomBytes(32).toString("base64");

export const example = (prefix: string) => ({
  config: { TunnelName: prefix, TunnelSecret: secret },
  drift: { TunnelName: `${prefix}-drift`, TunnelSecret: rotated },
  changed: { TunnelName: `${prefix}-changed`, TunnelSecret: rotated },
});
