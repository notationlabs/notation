/** @module-tag cost */
import { afterAll, beforeAll } from "vitest";
import { ElasticLoadBalancingV2ListenerCertificate } from "src/resources/elastic-load-balancing-v2";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import {
  deleteCertificates,
  example,
  importCertificates,
} from "./elastic-load-balancing-v2-listener-certificate.example";

describeE2e("ElasticLoadBalancingV2ListenerCertificate", () => {
  beforeAll(() => importCertificates(runPrefix));
  afterAll(deleteCertificates);
  testLifecycle(ElasticLoadBalancingV2ListenerCertificate, runPrefix, example);
});
