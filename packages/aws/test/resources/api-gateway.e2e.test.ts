import { afterAll, expect, it } from "vitest";
import {
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { Api } from "src/resources/api-gateway/api";
import { RouteAuth } from "src/resources/api-gateway/auth";
import { LambdaIntegration } from "src/resources/api-gateway/lambda-integration";
import { Route } from "src/resources/api-gateway/route";
import { Stage } from "src/resources/api-gateway/stage";
import { getAwsAccountId } from "src/resources/context";
import { describeE2e, region, runPrefix } from "../e2e";

/** Calls `operation` until it doesn't end pending, as the reconciler does. */
async function settle(
  operation: (context: ResourceOperationContext) => Promise<unknown>,
): Promise<void> {
  let context: ResourceOperationContext = {};
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await operation(context);
      return;
    } catch (error) {
      if (!ResourceOperationPendingError.is(error)) throw error;
      context = error.callbackContext ?? {};
      await new Promise((done) => setTimeout(done, error.retryAfterMs));
    }
  }
  throw new Error("The operation stayed pending");
}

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
  const authorizer = new RouteAuth("authorizer", {
    config: {} as any,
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

  it("reads a CORS configuration as config gives it, though API Gateway stores it in another form", async () => {
    const key = { ApiId: ApiId! };
    const { Description: _, ...withoutDescription } = apiParams;
    const CorsConfiguration = {
      AllowOrigins: ["https://Shop.example", "http://localhost:3000"],
      AllowHeaders: ["X-Team", "Content-Type"],
      AllowMethods: ["get", "POST"],
      ExposeHeaders: [] as string[],
    };
    const params = { ...withoutDescription, CorsConfiguration };
    await api.update!(key, { CorsConfiguration } as any, params, {} as any);

    const stored = (await api.read!(key)) as Record<string, unknown>;
    expect(stored.CorsConfiguration).toEqual({
      AllowOrigins: ["https://shop.example", "http://localhost:3000"],
      AllowHeaders: ["x-team", "content-type"],
      AllowMethods: ["GET", "POST"],
    });
    await expect(api.read!(key, undefined, params)).resolves.toMatchObject({
      CorsConfiguration,
    });
  });

  it("enables the default endpoint again when config no longer disables it", async () => {
    const key = { ApiId: ApiId! };
    const { Description: _, ...params } = apiParams;
    const change = { DisableExecuteApiEndpoint: true };
    await api.update!(key, change as any, { ...params, ...change }, {} as any);
    await expect(api.read!(key)).resolves.toMatchObject(change);

    await api.update!(
      key,
      { DisableExecuteApiEndpoint: undefined } as any,
      params,
      {} as any,
    );
    await expect(api.read!(key)).resolves.toMatchObject({
      DisableExecuteApiEndpoint: false,
    });
  });

  it("creates a stage, removes a stage variable and turns off automatic deployment", async () => {
    const key = { ApiId: ApiId!, StageName: "$default" };
    await stage.create({
      ...key,
      AutoDeploy: true,
      StageVariables: { a: "1 -._~:/?#&=,*@", b: "2" },
    });

    await settle((context) =>
      stage.update!(
        key,
        { StageVariables: { a: "1" }, AutoDeploy: undefined } as any,
        { ...key, StageVariables: { a: "1" } },
        context as any,
      ),
    );

    const read = (await stage.read!(key)) as Record<string, unknown>;
    expect(read.StageVariables).toEqual({ a: "1" });
    expect(read.AutoDeploy).toBe(false);
  });

  let IntegrationId: string;

  it("creates a Lambda integration and removes its description and timeout", async () => {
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
      TimeoutInMillis: 1000,
    }));
    const key = { ApiId: ApiId!, IntegrationId };

    await integration.update!(
      key,
      { Description: undefined, TimeoutInMillis: undefined } as any,
      params,
      {} as any,
    );

    const read = (await integration.read!(key)) as Record<string, unknown>;
    expect(read).toMatchObject({
      IntegrationType: "AWS_PROXY",
      TimeoutInMillis: 30000,
    });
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

  it("creates a JWT authorizer, and a route with a lower-case method that stops using it", async () => {
    const authParams = {
      ApiId: ApiId!,
      Name: "ne2e.jwt",
      AuthorizerType: "JWT",
      IdentitySource: ["$request.header.Authorization"],
      JwtConfiguration: {
        Audience: ["b", "a"],
        Issuer: "https://accounts.google.com",
      },
    } as const;
    const { AuthorizerId } = await authorizer.create(authParams as any);
    const authKey = { ApiId: ApiId!, AuthorizerId };
    await expect(authorizer.read!(authKey)).resolves.toEqual({
      ...authParams,
      AuthorizerId,
    });

    const params = {
      ApiId: ApiId!,
      RouteKey: "get /ne2e/{id}",
      Target: `integrations/${IntegrationId}`,
    };
    const jwt = {
      AuthorizationType: "JWT",
      AuthorizationScopes: ["orders:read", "admin"],
      AuthorizerId,
    } as const;
    const { RouteId } = await route.create({
      ...params,
      ...jwt,
      AuthorizationScopes: [...jwt.AuthorizationScopes],
    });
    const key = { ApiId: ApiId!, RouteId };
    await expect(route.find!(params)).resolves.toEqual({ RouteId });
    await expect(route.read!(key, undefined, params)).resolves.toMatchObject({
      ...params,
      ...jwt,
    });
    await expect(route.read!(key)).resolves.toMatchObject({
      RouteKey: "GET /ne2e/{id}",
    });

    await route.update!(
      key,
      {
        AuthorizationType: undefined,
        AuthorizationScopes: undefined,
        AuthorizerId: undefined,
      } as any,
      params,
      {} as any,
    );
    const read = (await route.read!(key)) as Record<string, unknown>;
    expect(read.AuthorizationType).toBe("NONE");
    expect(read.AuthorizerId).toBeUndefined();

    await route.delete(key, {} as any);
    await authorizer.delete(authKey, {} as any);
    await authorizer.delete(authKey, {} as any);
    await expect(authorizer.read!(authKey)).rejects.toSatisfy(
      ResourceNotFoundError.is,
    );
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
