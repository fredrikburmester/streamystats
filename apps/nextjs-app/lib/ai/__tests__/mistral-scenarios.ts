import { mock } from "bun:test";
import assert from "node:assert/strict";
import { stepCountIs, streamText, tool } from "ai";
import { z } from "zod";

mock.module("server-only", () => ({}));

const { CHAT_PROVIDER_PRESETS, createChatModel, detectChatPreset } =
  await import("../providers");
const preset = CHAT_PROVIDER_PRESETS.mistral;
const config = {
  provider: preset.provider,
  baseUrl: preset.baseUrl,
  apiKey: "test-mistral-key",
  model: preset.defaultModel,
};

assert.equal(detectChatPreset(config), "mistral");
for (const [baseUrl, isMistral] of [
  ["https://api.mistral.ai/v1/", true],
  ["https://api.openai.com/v1", false],
  ["https://gateway.example/api.mistral.ai/v1", false],
  ["not a url", false],
  [null, false],
] as const) {
  const model = createChatModel({ ...config, baseUrl });
  assert.ok(model && typeof model !== "string");
  assert.equal(model.provider.startsWith("mistral"), isMistral);
}

const requests: { url: string; headers: Headers; body: any }[] = [];
const responses: Response[] = [];
globalThis.fetch = (async (
  input: string | URL | Request,
  init?: RequestInit,
) => {
  requests.push({
    url: String(input),
    headers: new Headers(init?.headers),
    body: JSON.parse(String(init?.body)),
  });
  const response = responses.shift();
  assert.ok(response, "Unexpected provider request");
  return response;
}) as typeof fetch;

function streamResponse(deltas: unknown[], finishReason: string) {
  const chunks = deltas.map((delta, index) => ({
    id: "chunk",
    object: "chat.completion.chunk",
    created: 1798805411,
    model: "mistral-5-0-flash",
    choices: [
      {
        index: 0,
        delta,
        finish_reason: index === deltas.length - 1 ? finishReason : null,
      },
    ],
    p: "a",
  }));
  return new Response(
    `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`,
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

const thinking = (text: string) => ({
  type: "thinking",
  thinking: [{ type: "text", text }],
});

responses.push(
  streamResponse(
    [
      { role: "assistant", content: [thinking("Look up the stats")] },
      {
        content: "",
        tool_calls: [
          {
            id: "abc123def",
            index: 0,
            function: { name: "getWatchStats", arguments: '{"days":7}' },
          },
        ],
      },
    ],
    "tool_calls",
  ),
  streamResponse(
    [
      { role: "assistant", content: [thinking("Now answer")] },
      { content: [{ type: "text", text: "You watched " }] },
      { content: "42 minutes." },
    ],
    "stop",
  ),
);

const model = createChatModel(config);
assert.ok(model);
let toolExecutions = 0;
const stream = await streamText({
  model,
  messages: [{ role: "user", content: "How much did I watch?" }],
  tools: {
    getWatchStats: tool({
      description: "Get watch statistics",
      inputSchema: z.object({ days: z.number() }),
      execute: async ({ days }) => {
        assert.equal(days, 7);
        toolExecutions++;
        return { minutes: 42 };
      },
    }),
  },
  stopWhen: stepCountIs(5),
  maxRetries: 0,
})
  .toUIMessageStreamResponse()
  .text();

assert.doesNotMatch(stream, /"type":"error"/);
assert.match(stream, /"delta":"You watched "/);
assert.match(stream, /"delta":"42 minutes\."/);
assert.equal(toolExecutions, 1);
assert.equal(requests.length, 2);
assert.equal(requests[0].url, `${preset.baseUrl}/chat/completions`);
assert.equal(
  requests[0].headers.get("Authorization"),
  `Bearer ${config.apiKey}`,
);
assert.equal(requests[0].body.model, "mistral-5-flash");
assert.deepEqual(
  requests[1].body.messages.map((message: { role: string }) => message.role),
  ["user", "assistant", "tool"],
);
assert.equal(requests[1].body.messages[2].tool_call_id, "abc123def");
