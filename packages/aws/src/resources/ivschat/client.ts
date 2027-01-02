import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const IVSChat = (
  await optionalPackage(
    "ivschat",
    () => import("@notation/blueprints-aws-ivschat"),
  )
).IVSChat;

export const ivsChatClient = checked("ivschat", () => new IVSChat(options()));
