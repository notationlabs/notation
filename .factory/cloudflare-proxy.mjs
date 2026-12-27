// Sends the calls of Cloudflare's API to the hub's proxy, which adds the token. The container has no token, so an agent
// can't publish it. Node and Bun load this file before each program, because notation and blueprints call the API's own URL.
const API = "https://api.cloudflare.com/";
const PROXY = "http://cloudflare.factory/";

// The clients and the end-to-end tests need a value. The proxy replaces it.
process.env.CLOUDFLARE_API_TOKEN ||= "added-by-the-proxy";

const send = globalThis.fetch;
globalThis.fetch = Object.assign((input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  if (!url.startsWith(API)) return send(input, init);
  const proxied = url.replace(API, PROXY);
  return send(
    input instanceof Request ? new Request(proxied, input) : proxied,
    init,
  );
}, send);
