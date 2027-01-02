import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const PaymentCryptography = (
  await optionalPackage(
    "payment-cryptography",
    () => import("@notation/blueprints-aws-payment-cryptography"),
  )
).PaymentCryptography;

export const paymentCryptographyClient = checked(
  "payment-cryptography",
  () => new PaymentCryptography(options()),
);
