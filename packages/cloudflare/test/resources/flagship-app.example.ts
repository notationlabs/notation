export const example = (prefix: string) => ({
  config: { AppName: `${prefix}-checkout` },
  drift: { AppName: `${prefix}-drift` },
  changed: { AppName: `${prefix}-payments` },
});
