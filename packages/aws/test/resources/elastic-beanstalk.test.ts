import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ElasticBeanstalkConfigurationTemplate,
  ElasticBeanstalkEnvironment,
} from "src/resources/elastic-beanstalk";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

type Option = {
  Namespace: string;
  OptionName: string;
  ResourceName?: string;
  Value: string;
};
type Live = Record<string, any>;

const ID = "e-abc";
const ARN = "arn:aws:elasticbeanstalk:eu-west-1:1:environment/shop/shop-web";
const STACK = "64bit Amazon Linux 2023 v6.4.0 running Node.js 22";

let environment: Live | undefined;
let template: Live | undefined;
let options: Option[];
let tags: Record<string, string>;
/** The statuses that the next reads of the environment return. */
let statuses: string[];
/** Set while a change is a draft, or has failed. */
let draft: "pending" | "failed" | undefined;
/** What the next update does in place of its change. */
let broken: boolean;
let failures: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const lost = () =>
  Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
const tagsOf = (list: { Key: string; Value: string }[] = []) =>
  Object.fromEntries(list.map(({ Key, Value }) => [Key, Value]));
const sameOption = (a: Option, b: Option) =>
  a.Namespace === b.Namespace && a.OptionName === b.OptionName;
const ready = () => {
  if (statuses.length > 0) {
    throw awsError("InvalidParameterValue", "The environment isn't Ready.");
  }
};
const setOptions = ({ OptionSettings = [], OptionsToRemove = [] }: any) => {
  const gone = [...OptionSettings, ...OptionsToRemove];
  options = [
    ...options.filter((old) => !gone.some((entry) => sameOption(old, entry))),
    ...OptionSettings,
  ];
};
const secretOption = {
  Namespace: "aws:elasticbeanstalk:application:environment",
  OptionName: "DB_PASSWORD",
  Value: "hunter2",
};

beforeEach(() => {
  environment = undefined;
  template = undefined;
  options = [];
  tags = {};
  statuses = [];
  draft = undefined;
  broken = false;
  failures = {};
  fake = fakeDeploys(
    sdkClient("elastic-beanstalk", "ElasticBeanstalkClient"),
    [ElasticBeanstalkConfigurationTemplate, ElasticBeanstalkEnvironment],
    {
      CreateEnvironment({ OptionSettings, Tags, ...settings }) {
        failing("CreateEnvironment");
        environment = {
          ...settings,
          EnvironmentId: ID,
          EnvironmentArn: ARN,
          CNAME: "shop.example.com",
        };
        options = [secretOption, ...(OptionSettings ?? [])];
        tags = {
          Name: "shop-web",
          "elasticbeanstalk:environment-id": ID,
          ...tagsOf(Tags),
        };
        statuses = ["Launching", "Launching"];
        failing("CreateEnvironment:reply");
        return { EnvironmentId: ID };
      },
      DescribeEnvironments({ EnvironmentIds, EnvironmentNames }) {
        const Status = statuses.shift() ?? "Ready";
        if (Status === "Gone") environment = undefined;
        const asked =
          environment &&
          (EnvironmentIds?.includes(environment.EnvironmentId) ||
            EnvironmentNames?.includes(environment.EnvironmentName));
        return { Environments: asked ? [{ ...environment, Status }] : [] };
      },
      DescribeConfigurationSettings({ TemplateName }) {
        if (TemplateName) {
          return {
            ConfigurationSettings: [{ ...template, OptionSettings: options }],
          };
        }
        return {
          ConfigurationSettings: [
            ...(draft ? [{ DeploymentStatus: draft }] : []),
            { DeploymentStatus: "deployed", OptionSettings: options },
          ],
        };
      },
      UpdateEnvironment({ EnvironmentId, VersionLabel, ...settings }) {
        ready();
        expect(EnvironmentId).toBe(ID);
        if (VersionLabel) expect(settings).toEqual({});
        statuses = ["Updating", "Updating"];
        if (broken) {
          if (!VersionLabel) draft = "failed";
          return;
        }
        if (VersionLabel) environment!.VersionLabel = VersionLabel;
        const { OptionSettings, OptionsToRemove, ...others } = settings;
        setOptions({ OptionSettings, OptionsToRemove });
        Object.assign(environment!, others);
      },
      AssociateEnvironmentOperationsRole({ OperationsRole }) {
        ready();
        environment!.OperationsRole = OperationsRole;
      },
      DisassociateEnvironmentOperationsRole() {
        ready();
        delete environment!.OperationsRole;
      },
      TerminateEnvironment() {
        failing("TerminateEnvironment");
        statuses = ["Ready", "Terminating", "Terminating", "Terminated"];
      },
      DescribeApplications: () => ({
        Applications: [
          {
            ApplicationName: "shop",
            ConfigurationTemplates: template ? [template.TemplateName] : [],
          },
        ],
      }),
      CreateConfigurationTemplate({ OptionSettings, Tags, ...settings }) {
        failing("CreateConfigurationTemplate");
        template = settings;
        options = [secretOption, ...(OptionSettings ?? [])];
        tags = tagsOf(Tags);
      },
      UpdateConfigurationTemplate({
        OptionSettings,
        OptionsToRemove,
        ...rest
      }) {
        setOptions({ OptionSettings, OptionsToRemove });
        Object.assign(template!, rest);
      },
      DeleteConfigurationTemplate() {
        template = undefined;
      },
      ListTagsForResource: () => ({
        ResourceTags: Object.entries(tags).map(([Key, Value]) => ({
          Key,
          Value,
        })),
      }),
      UpdateTagsForResource({ TagsToAdd, TagsToRemove = [] }) {
        ready();
        for (const name of TagsToRemove) delete tags[name];
        Object.assign(tags, tagsOf(TagsToAdd));
      },
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);
const written = async () =>
  JSON.stringify([await fake.runtime.state.values(), fake.events]);

const size = (Value: string): Option => ({
  Namespace: "aws:autoscaling:asg",
  OptionName: "MaxSize",
  Value,
});
const subnets = (Value: string): Option => ({
  Namespace: "aws:ec2:vpc",
  OptionName: "Subnets",
  Value,
});

describe("ElasticBeanstalkEnvironment", () => {
  const deploy = (config: object = {}) =>
    fake.deploy(() => {
      new ElasticBeanstalkEnvironment("web", {
        config: {
          ApplicationName: "shop",
          EnvironmentName: "shop-web",
          SolutionStackName: STACK,
          ...config,
        },
      });
    });

  it("waits until the environment is ready, and terminates it once", async () => {
    const config = { OptionSettings: [size("2")], Tags: { team: "web" } };
    await deploy(config);
    expect(fake.takeWrites()).toEqual([
      [
        "CreateEnvironment",
        {
          ApplicationName: "shop",
          EnvironmentName: "shop-web",
          SolutionStackName: STACK,
          OptionSettings: [size("2")],
          Tags: [{ Key: "team", Value: "web" }],
        },
      ],
    ]);
    expect(statuses).toEqual([]);
    await deploy(config);
    expect(calls()).toEqual([]);
    expect(await written()).not.toContain("hunter2");
    await fake.destroy();
    expect(fake.takeWrites()).toEqual([
      ["TerminateEnvironment", { EnvironmentId: ID }],
    ]);
  });

  it("doesn't take over an environment, also after a lost answer", async () => {
    environment = { EnvironmentId: "e-other", EnvironmentName: "shop-web" };
    await expect(deploy()).rejects.toThrow("Refusing to take over");
    await fake.destroy();
    expect(calls()).toEqual([]);
    environment = undefined;
    failures["CreateEnvironment:reply"] = [lost()];
    await expect(deploy()).rejects.toThrow();
    await expect(deploy()).rejects.toThrow();
    await fake.destroy().catch(() => {});
    expect(calls()).toEqual(["CreateEnvironment"]);
  });

  it("makes each change in a call of its own, when it is ready", async () => {
    await deploy({ VersionLabel: "v1", OptionSettings: [size("2")] });
    calls();
    const config = {
      Description: "The shop",
      VersionLabel: "v2",
      OptionSettings: [subnets("a,b")],
      OperationsRole: "arn:aws:iam::1:role/ops",
      Tags: { team: "web" },
    };
    await deploy(config);
    expect(fake.takeWrites()).toEqual([
      [
        "UpdateEnvironment",
        {
          EnvironmentId: ID,
          Description: "The shop",
          OptionSettings: [subnets("a,b")],
          OptionsToRemove: [
            { Namespace: "aws:autoscaling:asg", OptionName: "MaxSize" },
          ],
        },
      ],
      ["UpdateEnvironment", { EnvironmentId: ID, VersionLabel: "v2" }],
      ["AssociateEnvironmentOperationsRole", expect.anything()],
      ["UpdateTagsForResource", expect.anything()],
    ]);
    expect(options).toContainEqual(secretOption);
    expect(tags).toMatchObject({ Name: "shop-web", team: "web" });
    await deploy(config);
    expect(calls()).toEqual([]);
    await deploy({ ...config, OperationsRole: undefined });
    expect(calls()).toEqual(["DisassociateEnvironmentOperationsRole"]);
  });

  it("finds a changed option, but not another order of a list", async () => {
    const config = { OptionSettings: [size("2"), subnets("a,b")] };
    await deploy(config);
    calls();
    options = options.map((option) =>
      option.OptionName === "Subnets"
        ? { ...option, ResourceName: "AutoScalingGroup", Value: "b,a" }
        : option,
    );
    await deploy(config);
    expect(calls()).toEqual([]);
    options = options.map((option) =>
      option.OptionName === "MaxSize" ? size("9") : option,
    );
    await deploy(config);
    expect(fake.takeWrites()).toEqual([
      ["UpdateEnvironment", { EnvironmentId: ID, OptionSettings: [size("2")] }],
    ]);
  });

  it("keeps a managed platform update", async () => {
    await deploy();
    calls();
    environment!.SolutionStackName = "newer";
    await deploy();
    await deploy({ Tags: { a: "1" } });
    expect(calls()).toEqual(["UpdateTagsForResource"]);
    await deploy({ SolutionStackName: undefined, PlatformArn: "arn:platform" });
    expect(calls()).toEqual(["UpdateEnvironment", "UpdateTagsForResource"]);
  });

  it("reports settings and versions that failed", async () => {
    await deploy({ VersionLabel: "v1" });
    calls();
    broken = true;
    await expect(
      deploy({ VersionLabel: "v1", OptionSettings: [size("2")] }),
    ).rejects.toThrow("couldn't change the settings");
    draft = undefined;
    await expect(deploy({ VersionLabel: "v2" })).rejects.toThrow(
      "couldn't change the version",
    );
    expect(calls()).toEqual(["UpdateEnvironment", "UpdateEnvironment"]);
    broken = false;
    await deploy({ VersionLabel: "v2" });
    expect(environment!.VersionLabel).toBe("v2");
  });

  it("refuses to replace, and to remove what AWS can't remove", async () => {
    await deploy({ VersionLabel: "v1" });
    calls();
    await expect(
      deploy({ VersionLabel: "v1", EnvironmentName: "shop-new" }),
    ).rejects.toThrow("can't change EnvironmentName");
    await expect(deploy()).rejects.toThrow("remove VersionLabel");
    await expect(
      deploy({ VersionLabel: "v1", TemplateName: "small" }),
    ).rejects.toThrow("can't go with");
    expect(calls()).toEqual([]);
  });

  it.each([
    [{ OptionSettings: [secretOption] }, "can hold secrets"],
    [
      {
        OptionSettings: [
          {
            Namespace: "aws:rds:dbinstance",
            OptionName: "DBPassword",
            Value: "hunter2",
          },
        ],
      },
      "can hold secrets",
    ],
    [
      {
        OptionSettings: [
          {
            Namespace: "aws:elasticbeanstalk:container:tomcat:jvmoptions",
            OptionName: "JVM Options",
            Value: "-Dpassword=hunter2",
          },
        ],
      },
      "can hold secrets",
    ],
    [
      {
        OptionSettings: [
          {
            Namespace: "aws:elasticbeanstalk:application:environmentsecrets",
            OptionName: "DB_PASSWORD",
            Value: "hunter2",
          },
        ],
      },
      "Expected the ARN",
    ],
    [{ OptionSettings: [size("1"), size("2")] }, "only once"],
    [{ SolutionStackName: undefined }, "needs SolutionStackName"],
    [{ PlatformArn: "arn:platform" }, "can't go with"],
  ])("refuses %j", async (config, message) => {
    const error: Error = await deploy(config).then(
      () => new Error("none"),
      (error) => error,
    );
    expect(error.message).toContain(message);
    expect(error.message).not.toContain("hunter2");
    expect(calls()).toEqual([]);
  });
});

describe("ElasticBeanstalkConfigurationTemplate", () => {
  const deploy = (config: object = {}) =>
    fake.deploy(() => {
      new ElasticBeanstalkConfigurationTemplate("small", {
        config: {
          ApplicationName: "shop",
          TemplateName: "small",
          SolutionStackName: STACK,
          ...config,
        },
      });
    });

  it("creates, changes and deletes a template", async () => {
    await deploy({
      Description: "Small",
      OptionSettings: [size("1"), subnets("a")],
    });
    calls();
    await deploy({ OptionSettings: [size("2")], Tags: { team: "web" } });
    expect(fake.takeWrites()).toEqual([
      [
        "UpdateConfigurationTemplate",
        {
          ApplicationName: "shop",
          TemplateName: "small",
          Description: "",
          OptionSettings: [size("2")],
          OptionsToRemove: [
            { Namespace: "aws:ec2:vpc", OptionName: "Subnets" },
          ],
        },
      ],
      ["UpdateTagsForResource", expect.anything()],
    ]);
    expect(options).toContainEqual(secretOption);
    await deploy({ OptionSettings: [size("2")], Tags: { team: "web" } });
    expect(calls()).toEqual([]);
    expect(await written()).not.toContain("hunter2");
    await fake.destroy();
    expect(calls()).toEqual(["DeleteConfigurationTemplate"]);
    await fake.destroy();
  });

  it("creates a template again that someone deleted", async () => {
    await deploy();
    calls();
    template = undefined;
    await deploy();
    expect(calls()).toEqual(["CreateConfigurationTemplate"]);
    template = undefined;
    await fake.destroy();
    expect(calls()).toEqual([]);
  });

  it("doesn't take over or replace a template", async () => {
    template = { TemplateName: "small" };
    await expect(deploy()).rejects.toThrow("Refusing to take over");
    await fake.destroy();
    expect(calls()).toEqual([]);
    template = undefined;
    await deploy();
    calls();
    await expect(deploy({ SolutionStackName: "other" })).rejects.toThrow(
      "can't change SolutionStackName",
    );
    expect(calls()).toEqual([]);
  });

  it("refuses a template without a source, or with a secret", async () => {
    await expect(deploy({ SolutionStackName: undefined })).rejects.toThrow(
      "needs SolutionStackName, PlatformArn",
    );
    await expect(deploy({ OptionSettings: [secretOption] })).rejects.toThrow(
      "can hold secrets",
    );
    expect(calls()).toEqual([]);
  });
});
