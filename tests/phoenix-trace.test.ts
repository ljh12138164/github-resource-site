import assert from "node:assert/strict";
import http from "node:http";
import { afterEach, describe, it } from "node:test";
import {
  flushPhoenixTraces,
  resetPhoenixTracerForTest,
  traceLlmCall,
} from "@openpick/server-core/phoenix-trace";

describe("phoenix-trace", () => {
  const originalEndpoint = process.env.PHOENIX_COLLECTOR_ENDPOINT;
  const originalKey = process.env.PHOENIX_API_KEY;

  afterEach(async () => {
    await resetPhoenixTracerForTest();
    if (originalEndpoint === undefined) delete process.env.PHOENIX_COLLECTOR_ENDPOINT;
    else process.env.PHOENIX_COLLECTOR_ENDPOINT = originalEndpoint;
    if (originalKey === undefined) delete process.env.PHOENIX_API_KEY;
    else process.env.PHOENIX_API_KEY = originalKey;
  });

  it("acts as a zero-cost no-op when Phoenix env vars are unset", async () => {
    delete process.env.PHOENIX_COLLECTOR_ENDPOINT;
    delete process.env.PHOENIX_API_KEY;

    const result = await traceLlmCall(
      {
        name: "noop.test",
        model: "MiniCPM5-15B-A2.5B",
        feature: "unit-test",
        input: "hello",
      },
      async (ctx) => {
        ctx.markFirstToken();
        ctx.setOutput("world");
        ctx.setTokens({ prompt: 2, completion: 3, total: 5 });
        return "ok";
      },
    );

    assert.equal(result, "ok");
  });

  it("exports OTLP protobuf trace with Bearer auth on flush", async () => {
    const received: Array<{
      url: string | undefined;
      auth: string | undefined;
      contentType: string | undefined;
      body: Buffer;
    }> = [];

    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        received.push({
          url: req.url,
          auth: req.headers.authorization,
          contentType: req.headers["content-type"],
          body: Buffer.concat(chunks),
        });
        res.writeHead(200);
        res.end();
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP address");

    try {
      process.env.PHOENIX_COLLECTOR_ENDPOINT = `http://127.0.0.1:${address.port}`;
      process.env.PHOENIX_API_KEY = "test-phoenix-key";

      const out = await traceLlmCall(
        {
          name: "chat.gemma",
          model: "gemma-4-31b-it",
          provider: "google",
          feature: "software-chat",
          target: "gemini-gateway",
          input: "sample-input",
        },
        async (ctx) => {
          ctx.markFirstToken();
          ctx.setOutput("sample-output");
          ctx.setTokens({ prompt: 10, completion: 5, total: 15 });
          return 42;
        },
      );

      assert.equal(out, 42);
      await flushPhoenixTraces();

      assert.equal(received.length, 1);
      assert.equal(received[0].url, "/v1/traces");
      assert.equal(received[0].auth, "Bearer test-phoenix-key");
      assert.ok(String(received[0].contentType).includes("application/x-protobuf"));
      const bodyText = received[0].body.toString("utf8");
      assert.ok(bodyText.includes("github-resource-site"));
      assert.ok(bodyText.includes("gemma-4-31b-it"));
    } finally {
      await resetPhoenixTracerForTest();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("rethrows business errors and never fails when collector is unreachable", async () => {
    process.env.PHOENIX_COLLECTOR_ENDPOINT = "http://127.0.0.1:1";
    process.env.PHOENIX_API_KEY = "test-phoenix-key";

    await assert.rejects(
      traceLlmCall(
        {
          name: "llm.fail",
          model: "MiniCPM5-15B-A2.5B",
          feature: "repo-review",
          input: "boom",
        },
        async () => {
          throw new Error("business_boom");
        },
      ),
      /business_boom/,
    );

    await assert.doesNotReject(() => flushPhoenixTraces());
  });
});
