import * as v from "valibot";

export const Order = v.object({ id: v.string(), item: v.string() });
