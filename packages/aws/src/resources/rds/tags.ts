import { tagCalls } from "src/resources/utils/database/tags";
import { rdsClient } from "./client";

export const rdsTags = tagCalls(rdsClient);
export const { read: readTags, write: writeTags } = rdsTags;
