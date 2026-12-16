import { kv } from "@notation/cloudflare/resources";

export const greetings = new kv.KVNamespace("greetings", {
  config: { Title: "greeting-app-messages" },
});

new kv.KVValue("welcome", {
  config: { Key: "welcome", Value: "Hello" },
  dependencies: { namespace: greetings },
});
