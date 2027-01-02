import { sageMakerClient } from "./client";
import { findLive } from "./shared";

/** Describes an endpoint configuration, or returns undefined without one. */
export function findEndpointConfig(EndpointConfigName: string) {
  const sageMaker = sageMakerClient();
  return findLive(
    () => sageMaker.describeEndpointConfig({ EndpointConfigName }),
    {
      name: EndpointConfigName,
      page: async (NextToken) => {
        const output = await sageMaker.listEndpointConfigs({
          NameContains: EndpointConfigName,
          NextToken,
        });
        return {
          names: (output.EndpointConfigs ?? []).map(
            (entry) => entry.EndpointConfigName,
          ),
          next: output.NextToken,
        };
      },
    },
  );
}
