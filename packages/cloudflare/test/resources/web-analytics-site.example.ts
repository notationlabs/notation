export const example = (prefix: string) => ({
  config: { Host: `${prefix}.example.com` },
  changed: { Host: `${prefix}-changed.example.com` },
  // The blueprint says that Cloudflare never returns the hostname.
  writeOnly: ["Host" as const],
});
