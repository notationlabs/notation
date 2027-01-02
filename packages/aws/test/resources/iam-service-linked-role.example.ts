// With a suffix, EC2 Auto Scaling makes another role next to the one that the
// account may have, and only the test uses it.
export const example = (prefix: string) => {
  const config = {
    AWSServiceName: "autoscaling.amazonaws.com",
    CustomSuffix: prefix,
    Description: "Made by a test",
  };
  return {
    config,
    changed: { ...config, Description: "Changed by a test" },
    drift: { ...config, Description: "Changed outside deploy" },
  };
};
