import { tagCalls } from "src/resources/utils/database/tags";
import { docDBClient } from "./client";

export const docDBTags = tagCalls(docDBClient);
