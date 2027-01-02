import type { SchemaItem } from "@notation/resource";

type Items = Record<string, SchemaItem>;
type IsKey = { primaryKey: true } | { secondaryKey: true };
type ValueOf<Item> = Item extends SchemaItem<infer Value> ? Value : never;

/** The names of the items that match `Is`, and not `Not`. */
type Names<I, Is, Not = never> = {
  [K in keyof I]: I[K] extends Is ? (I[K] extends Not ? never : K) : never;
}[keyof I];

type Param = { propertyType: "param" };
type Required = Param & { presence: "required" };
type Optional = Param & { presence: "optional" };
type Fixed = { immutable: true };
type Computed = { propertyType: "computed" };

type Values<I, Needed extends keyof I, Maybe extends keyof I> = {
  [K in Needed]: ValueOf<I[K]>;
} & { [K in Maybe]?: ValueOf<I[K]> };

/** The types that `resource` needs, taken from the items of a schema. */
export type SchemaOf<I extends Items> = {
  Key: { [K in Names<I, IsKey>]: ValueOf<I[K]> };
  CreateParams: Values<I, Names<I, Required>, Names<I, Optional>>;
  UpdateParams: Values<I, Names<I, Required, Fixed>, Names<I, Optional, Fixed>>;
  ReadResult: Values<
    I,
    Names<I, Computed & { presence: "required" }, IsKey>,
    Names<I, Computed & { presence: "optional" }, IsKey>
  >;
};
