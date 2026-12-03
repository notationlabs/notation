import type { Encoding } from "../encoding.ts";
import type { DialectFacts } from "../facts.ts";
import { awsSdk } from "./aws-sdk.ts";
import { http } from "./http.ts";

export function encodingOf({ encoding }: DialectFacts): Encoding {
  switch (encoding.kind) {
    case "http":
      return http;
    case "aws-sdk":
      return (input) => awsSdk(encoding.services, input);
  }
}
