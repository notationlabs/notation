import { afterAll, expect, it } from "vitest";
import { ResourceNotFoundError } from "@notation/resource";
import { Api } from "src/resources/api-gateway/api";
import { LambdaIntegration } from "src/resources/api-gateway/lambda-integration";
import { Route } from "src/resources/api-gateway/route";
import { Stage } from "src/resources/api-gateway/stage";
import { getAwsAccountId } from "src/resources/context";
import { describeE2e, region, runPrefix } from "../e2e";

// Calls the operations of the resources directly, on one HTTP API that the
// test creates. Deleting the API deletes everything else that the test
// creates, so the cleanup deletes only that API, by its ID.
describeE2e("API Gateway resources", () => {
  const api = new Api("api", { config: { ProtocolType: "HTTP" } });
  const stage = new Stage("stage", {
    config: { StageName: "$default" },
    dependencies: {} as any,
  });
  const integration = new LambdaIntegration("integration", {
    config: {},
    dependencies: {} as any,
  });
  const route = new Route("route", {
    config: { RouteKey: "GET /ne2e" },
    dependencies: {} as any,
  });

  const apiParams = {
    Name: `${runPrefix}-api`,
    ProtocolType: "HTTP",
    Description: "ne2e",
  } as const;
  let ApiId: string | undefined;

  afterAll(async () => {
    if (ApiId) await api.delete({ ApiId }, {} as any);
  });

  it("creates an API, reads it, and removes a description and a CORS member", async () => {
    ({ ApiId } = await api.create(apiParams));
    const key = { ApiId };

    const created = await api.read!(key);
    expect(created).toMatchObject({
      Name: apiParams.Name,
      Description: "ne2e",
    });
    expect(created.ExecuteApiSourceArn).toBe(
      `arn:aws:execute-api:${region}:${await getAwsAccountId()}:${ApiId}/*/*`,
    );

    const { Description: _, ...withoutDescription } = apiParams;
    const cors = { AllowOrigins: ["https://example.com"], MaxAge: 60 };
    await api.update!(
      key,
      { Description: undefined, CorsConfiguration: cors } as any,
      { ...withoutDescription, CorsConfiguration: cors },
      {} as any,
    );
    const updated = (await api.read!(key)) as Record<string, unknown>;
    expect(updated.Description).toBeUndefined();
    expect(updated.CorsConfiguration).toMatchObject(cors);

    const lessCors = { AllowOrigins: ["https://example.com"] };
    await api.update!(
      key,
      { CorsConfiguration: lessCors } as any,
      { ...withoutDescription, CorsConfiguration: lessCors },
      {} as any,
    );
    const trimmed = (await api.read!(key)) as Record<string, unknown>;
    expect(trimmed.CorsConfiguration).toEqual(lessCors);
  });

  it("creates a stage and removes a stage variable", async () => {
    const key = { ApiId: ApiId!, StageName: "$default" };
    await stage.create({
      ...key,
      AutoDeploy: true,
      StageVariables: { a: "1", b: "2" },
    });

    await stage.update!(
      key,
      { StageVariables: { a: "1" } } as any,
      { ...key, AutoDeploy: true, StageVariables: { a: "1" } },
      {} as any,
    );

    const read = (await stage.read!(key)) as Record<string, unknown>;
    expect(read.StageVariables).toEqual({ a: "1" });
  });

  let IntegrationId: string;

  it("creates a Lambda integration and removes its description", async () => {
    const functionArn = `arn:aws:lambda:${region}:${await getAwsAccountId()}:function:${runPrefix}-missing`;
    const params = {
      ApiId: ApiId!,
      IntegrationType: "AWS_PROXY",
      IntegrationMethod: "POST",
      IntegrationUri: `arn:aws:apigateway:${region}:lambda:path/2015-03-31/functions/${functionArn}/invocations`,
      PayloadFormatVersion: "2.0",
    } as const;
    ({ IntegrationId } = await integration.create({
      ...params,
      Description: "ne2e",
    }));
    const key = { ApiId: ApiId!, IntegrationId };

    await integration.update!(
      key,
      { Description: undefined } as any,
      params,
      {} as any,
    );

    const read = (await integration.read!(key)) as Record<string, unknown>;
    expect(read).toMatchObject({ IntegrationType: "AWS_PROXY" });
    expect(read.Description).toBeUndefined();
  });

  it("creates a route, changes its route key, and finds it by the key", async () => {
    const params = {
      ApiId: ApiId!,
      RouteKey: "GET /ne2e",
      AuthorizationType: "NONE",
      AuthorizationScopes: [] as string[],
      Target: `integrations/${IntegrationId}`,
    } as const;
    const { RouteId } = await route.create(params);
    const key = { ApiId: ApiId!, RouteId };

    await route.update!(
      key,
      { RouteKey: "GET /ne2e-2" } as any,
      { ...params, RouteKey: "GET /ne2e-2" },
      {} as any,
    );

    await expect(route.read!(key)).resolves.toMatchObject({
      RouteKey: "GET /ne2e-2",
      Target: params.Target,
    });
    await expect(
      route.find!({ ApiId: ApiId!, RouteKey: "GET /ne2e-2" }),
    ).resolves.toEqual({ RouteId });

    await route.delete(key, {} as any);
    await route.delete(key, {} as any);
    await expect(route.read!(key)).rejects.toSatisfy(ResourceNotFoundError.is);
  });

  it("deletes the integration, the stage and the API, each again without an error", async () => {
    const integrationKey = { ApiId: ApiId!, IntegrationId };
    await integration.delete(integrationKey, {} as any);
    await integration.delete(integrationKey, {} as any);

    const stageKey = { ApiId: ApiId!, StageName: "$default" };
    await stage.delete(stageKey, {} as any);
    await stage.delete(stageKey, {} as any);

    await api.delete({ ApiId: ApiId! }, {} as any);
    await api.delete({ ApiId: ApiId! }, {} as any);
    await expect(api.read!({ ApiId: ApiId! })).rejects.toSatisfy(
      ResourceNotFoundError.is,
    );
  });
});
