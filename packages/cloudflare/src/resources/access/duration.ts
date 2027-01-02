const units = { ns: 1e-9, us: 1e-6, ms: 1e-3, s: 1, m: 60, h: 3600 };

/** Returns the seconds of a duration, such as `2h45m`. */
export const seconds = (duration: unknown) =>
  [...String(duration).matchAll(/([\d.]+)(ns|us|ms|s|m|h)/g)].reduce(
    (sum, [, count, unit]) =>
      sum + Number(count) * units[unit as keyof typeof units],
    0,
  );
