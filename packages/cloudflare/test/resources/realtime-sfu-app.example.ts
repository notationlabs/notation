export const example = (prefix: string) => ({
  config: { AppName: `${prefix}-calls` },
  drift: { AppName: `${prefix}-drift` },
  changed: { AppName: `${prefix}-meetings` },
});
