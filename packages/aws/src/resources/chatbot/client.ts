import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Chatbot = (
  await optionalPackage(
    "chatbot",
    () => import("@notation/blueprints-aws-chatbot"),
  )
).Chatbot;

export const chatbotClient = checked("chatbot", () => new Chatbot(options()));
