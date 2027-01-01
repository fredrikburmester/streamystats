import { mock } from "bun:test";
import assert from "node:assert/strict";
import { stepCountIs, streamText, tool } from "ai";
import { z } from "zod";

mock.module("server-only", () => ({}));

const { CHAT_PROVIDER_PRESETS, createChatModel } = await import("../providers");
const { testChatConnection } = await import("../../db/server");

type SentBody = {
  model?: unknown;
  reasoning_effort?: unknown;
  tools?: unknown[];
} & Record<string, unknown>;

const requests: { url: string; body: SentBody }[] = [];
let responses: Response[] = [];
globalThis.fetch = (async (
  input: string | URL | Request,
  init?: RequestInit,
) => {
  requests.push({ url: String(input), body: JSON.parse(String(init?.body)) });
  const response = responses.shift();
  assert.ok(response, "Unexpected provider request");
  return response;
}) as typeof fetch;

function chatStream(model: string) {
  const chunk = (delta: object, finish: string | null) =>
    `data: ${JSON.stringify({
      id: "chatcmpl-test",
      object: "chat.completion.chunk",
      created: 0,
      model,
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`;
  return new Response(
    `${chunk({ role: "assistant", content: "Hi" }, null)}${chunk({}, "stop")}data: [DONE]\n\n`,
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

// OpenAI preset: the chat route always sends tools, so the request has to
// be one the default model accepts with tools on Chat Completions.
const openai = CHAT_PROVIDER_PRESETS.openai;
assert.equal(openai.defaultModel, "gpt-6-luna");
responses = [chatStream(openai.defaultModel)];
const model = createChatModel({
  provider: openai.provider,
  baseUrl: openai.baseUrl,
  apiKey: "test-openai-key",
  model: openai.defaultModel,
});
assert.ok(model);
const result = streamText({
  model,
  messages: [{ role: "user", content: "Hi" }],
  tools: {
    getWatchStats: tool({
      description: "Get watch statistics",
      inputSchema: z.object({ userId: z.string() }),
      execute: async () => ({ minutes: 42 }),
    }),
  },
  stopWhen: stepCountIs(5),
});
assert.equal(await result.text, "Hi");
assert.equal(requests[0].url, "https://api.openai.com/v1/chat/completions");
assert.equal(requests[0].body.model, "gpt-6-luna");
assert.equal(requests[0].body.reasoning_effort, "none");
assert.equal(requests[0].body.tools?.length, 1);
assert.equal("temperature" in requests[0].body, false);
assert.equal("max_tokens" in requests[0].body, false);

// Anthropic preset: the connection check sends the preset model as is.
const anthropic = CHAT_PROVIDER_PRESETS.anthropic;
assert.equal(anthropic.defaultModel, "claude-sonnet-5-5");
responses = [Response.json({ id: "msg_test", type: "message" })];
assert.deepEqual(
  await testChatConnection({
    config: {
      provider: anthropic.provider,
      baseUrl: anthropic.baseUrl,
      apiKey: "test-anthropic-key",
      model: anthropic.defaultModel,
    },
  }),
  { success: true, message: "Connection successful" },
);
assert.equal(requests[1].body.model, "claude-sonnet-5-5");

assert.equal(
  CHAT_PROVIDER_PRESETS.openrouter.defaultModel,
  "openai/gpt-6-luna",
);
assert.equal(requests.length, 2);
