import * as v from "valibot";

/** Checks that an object sets exactly one of its members in `names`. */
export const exactlyOne = <T extends object>(...names: (keyof T & string)[]) =>
  v.check<T, string>(
    (value) => names.filter((name) => value[name] !== undefined).length === 1,
    `Expected exactly one of ${names.join(", ")}`,
  );
