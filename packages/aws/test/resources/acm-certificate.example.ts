import type { ACMCertificate } from "src/resources/acm";

type Config = NonNullable<
  ConstructorParameters<typeof ACMCertificate>[1]
>["config"];

// ACM never issues it, because nobody adds the DNS records to example.com.
export const example = (prefix: string) => {
  const names = {
    DomainName: `${prefix}.example.com`,
    SubjectAlternativeNames: [`*.${prefix}.example.com`],
  };
  return {
    config: {
      ...names,
      Tags: { run: prefix, stage: "one" },
    } satisfies Config,
    drift: {
      ...names,
      Tags: { run: prefix, added: "outside" },
    } satisfies Config,
    changed: {
      ...names,
      Tags: { run: prefix, stage: "two" },
    } satisfies Config,
  };
};
