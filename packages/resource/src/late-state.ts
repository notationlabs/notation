// A registered symbol, so that it also works between two copies of this package.
const lateState = Symbol.for("notation.lateState");

/**
 * Marks the `state` of an update as read later than the last write, such as
 * after a destroy that failed. The mark is kept when the object is spread.
 */
export const markLateState = <S extends object>(state: S): S => ({
  ...state,
  [lateState]: true,
});

/**
 * Whether the `state` that `update` received was read later than the last write.
 * It can then have settings that the code never had. The mark is missing after a
 * takeover, and if the Blood engine or v0.45.0 made the read.
 */
export const isLateState = (state: object): boolean => lateState in state;
