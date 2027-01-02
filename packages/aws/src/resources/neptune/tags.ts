import { tagCalls } from "src/resources/utils/database/tags";
import { neptuneClient } from "./client";

export const neptuneTags = tagCalls(neptuneClient);
