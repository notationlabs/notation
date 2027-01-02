import type { createResourceRegistry } from "@notation/reconciler";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

type Live = Record<string, any>;
type Registry = Parameters<typeof createResourceRegistry>[0];

type Kind = {
  /** The params that identify a resource, with its name last. */
  key: string[];
  /** The output with the state, and the state of one that is ready. */
  status?: [name: string, ready: string];
  /** Whether Describe answers with an error of its own for a missing name. */
  notFound?: true;
  /** The List call, and the output with its entries. */
  list?: [call: string, entries: string];
  /** The output of Describe that holds the resource. */
  wrap?: string;
  /** Changes what Create stores, or what Update does. */
  created?: (live: Live) => void;
  updated?: (live: Live, input: Live) => void;
};

const KINDS = {
  Endpoint: {
    key: ["EndpointName"],
    status: ["EndpointStatus", "InService"],
    list: ["ListEndpoints", "Endpoints"],
  },
  EndpointConfig: {
    key: ["EndpointConfigName"],
    list: ["ListEndpointConfigs", "EndpointConfigs"],
  },
  Domain: {
    key: ["DomainId"],
    status: ["Status", "InService"],
    notFound: true,
    list: ["ListDomains", "Domains"],
    created: (live) => {
      live.DomainId = "d-1";
      live.HomeEfsFileSystemId = "fs-1";
    },
  },
  Space: {
    key: ["DomainId", "SpaceName"],
    status: ["Status", "InService"],
    notFound: true,
  },
  App: {
    key: ["DomainId", "UserProfileName", "SpaceName", "AppType", "AppName"],
    status: ["Status", "InService"],
    notFound: true,
  },
  FeatureGroup: {
    key: ["FeatureGroupName"],
    status: ["FeatureGroupStatus", "Created"],
    notFound: true,
    updated: (live, { FeatureAdditions = [], OnlineStoreConfig }) => {
      live.FeatureDefinitions = [
        ...live.FeatureDefinitions,
        ...FeatureAdditions,
      ];
      delete live.FeatureAdditions;
      if (OnlineStoreConfig) {
        live.OnlineStoreConfig = {
          ...live.online,
          ...OnlineStoreConfig,
        };
      }
      live.LastUpdateStatus = { Status: "Successful" };
    },
  },
  NotebookInstance: {
    key: ["NotebookInstanceName"],
    status: ["NotebookInstanceStatus", "InService"],
    list: ["ListNotebookInstances", "NotebookInstances"],
    created: (live) => {
      live.NotebookInstanceLifecycleConfigName = live.LifecycleConfigName;
      live.RootAccess ??= "Enabled";
      live.VolumeSizeInGB ??= 5;
    },
    updated: (live, input) => {
      live.NotebookInstanceStatus = "Stopped";
      if (input.LifecycleConfigName) {
        live.NotebookInstanceLifecycleConfigName = input.LifecycleConfigName;
      }
      if (input.DisassociateLifecycleConfig) {
        delete live.NotebookInstanceLifecycleConfigName;
      }
    },
  },
  ModelPackageGroup: {
    key: ["ModelPackageGroupName"],
    status: ["ModelPackageGroupStatus", "Completed"],
    list: ["ListModelPackageGroups", "ModelPackageGroupSummaryList"],
  },
  CodeRepository: {
    key: ["CodeRepositoryName"],
    list: ["ListCodeRepositories", "CodeRepositorySummaryList"],
    updated: (live, { GitConfig }) => {
      live.GitConfig = { ...live.git, ...GitConfig };
    },
  },
  Workteam: {
    key: ["WorkteamName"],
    list: ["ListWorkteams", "Workteams"],
    wrap: "Workteam",
  },
} satisfies Record<string, Kind>;

/**
 * A fake of the SageMaker API that keeps what it gets. Like SageMaker, it has
 * the same validation error for a missing name as for a bad request, for the
 * resources without an error of their own. A list returns one entry a page.
 */
export function fakeSageMaker(classes: Registry) {
  const stores = {} as Record<keyof typeof KINDS, Map<string, Live>>;
  const tags = new Map<string, Record<string, string>>();
  /** The states that the next reads of any resource return first. */
  const states: string[] = [];
  /** The errors of the next calls, by the name of the call. */
  const failures: Record<string, Error[]> = {};
  const answers: Record<string, (input: any) => unknown> = {};

  const on = (call: string, answer: (input: any) => unknown) => {
    answers[call] = (input) => {
      const error = failures[call]?.shift();
      if (error) throw error;
      return answer(input);
    };
  };

  for (const [name, kind] of Object.entries(KINDS as Record<string, Kind>)) {
    const store = (stores[name as keyof typeof KINDS] = new Map<
      string,
      Live
    >());
    const idOf = (input: Live) => kind.key.map((k) => input[k] ?? "").join("/");
    const arnOf = (input: Live) =>
      `arn:aws:sagemaker:us-west-2:123456789012:${name.toLowerCase()}/${idOf(input)}`;
    const target = (input: Live) => {
      const live = store.get(idOf(input));
      if (live) return live;
      throw kind.notFound
        ? awsError("ResourceNotFound", `No ${name}`)
        : awsError("ValidationException", `Could not find ${name}`);
    };

    on(`Create${name}`, ({ Tags = [], ...settings }) => {
      const live: Live = JSON.parse(JSON.stringify(settings));
      if (kind.status) live[kind.status[0]] = kind.status[1];
      kind.created?.(live);
      live.online = live.OnlineStoreConfig;
      live.git = live.GitConfig;
      live[`${name}Arn`] = arnOf(live);
      store.set(idOf(live), live);
      tags.set(
        arnOf(live),
        Object.fromEntries(Tags.map((t: any) => [t.Key, t.Value])),
      );
      const reply = failures[`Create${name}:reply`]?.shift();
      if (reply) throw reply;
      return { [`${name}Arn`]: arnOf(live), DomainId: live.DomainId };
    });
    on(`Describe${name}`, (input) => {
      let live = { ...target(input) };
      const next = kind.status && states.shift();
      if (next === "GONE") {
        store.delete(idOf(input));
        target(input);
      }
      if (next) live[kind.status![0]] = next;
      return kind.wrap ? { [kind.wrap]: live } : live;
    });
    on(`Update${name}`, (input) => {
      const live = target(input);
      if (kind.updated) {
        const { GitConfig: _, OnlineStoreConfig: __, ...rest } = input;
        Object.assign(live, JSON.parse(JSON.stringify(rest)));
        kind.updated(live, input);
      } else {
        Object.assign(live, JSON.parse(JSON.stringify(input)));
      }
    });
    on(`Delete${name}`, (input) => {
      target(input);
      // The states that are left are those of the delete.
      if (states.length === 0) store.delete(idOf(input));
      return { Success: true };
    });
    if (kind.list) {
      const [call, entries] = kind.list;
      on(call, ({ NameContains = "", NextToken }) => {
        const names = [...store.values()].filter((live) =>
          String(live[kind.key.at(-1)!]).includes(NameContains),
        );
        const index = Number(NextToken ?? 0);
        return {
          [entries]: names.slice(index, index + 1),
          NextToken: index + 1 < names.length ? String(index + 1) : undefined,
        };
      });
    }
  }

  on("ListTags", ({ ResourceArn }) => ({
    Tags: Object.entries(tags.get(ResourceArn) ?? {}).map(([Key, Value]) => ({
      Key,
      Value,
    })),
  }));
  on("AddTags", ({ ResourceArn, Tags }) => {
    const live = tags.get(ResourceArn)!;
    for (const { Key, Value } of Tags) live[Key] = Value;
  });
  on("DeleteTags", ({ ResourceArn, TagKeys }) => {
    for (const key of TagKeys) delete tags.get(ResourceArn)![key];
  });
  on("StopNotebookInstance", (input) => {
    stores.NotebookInstance.get(
      input.NotebookInstanceName,
    )!.NotebookInstanceStatus = "Stopped";
  });

  const fake = fakeDeploys(
    sdkClient("sagemaker", "SageMakerClient"),
    classes,
    answers,
  );
  return { ...fake, stores, tags, states, failures };
}

/** The names of calls, without their inputs. */
export const callsOf = (writes: [call: string, input: object][]) =>
  writes.map(([call]) => call);
