export const example = (prefix: string) => ({
  config: { GroupName: `${prefix}-group`, Path: "/ne2e/one/" },
  changed: { GroupName: `${prefix}-group`, Path: "/ne2e/two/" },
  drift: { GroupName: `${prefix}-group`, Path: "/ne2e/three/" },
});
