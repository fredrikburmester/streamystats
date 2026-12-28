import assert from "node:assert/strict";
import { mock } from "bun:test";

const servers = {
  id: "serverId",
  name: "name",
  embeddingStopRequested: "stop",
  autoGenerateEmbeddings: "auto",
};
const items = { id: "id", serverId: "serverId", processed: "processed", type: "type" };
const people = { name: "name", id: "id", serverId: "serverId" };
const itemPeople = {
  type: "type",
  role: "role",
  personId: "personId",
  serverId: "serverId",
  itemId: "itemId",
  sortOrder: "sortOrder",
};

let pending: Array<{ id: string; serverId: number; name: string; type: string }> = [];
let requests = 0;
let stopAfter = 20;
let mode: "offline" | "recover" | "invalid" | "wrong-dimension" | "stop";
const delays: number[] = [];
const statuses: string[] = [];
let resultMessage: unknown = null;

type Filter = { key: string; value: unknown };
const db = {
  select: (projection?: Record<string, unknown>) => ({
    from: (table: unknown) => ({
      where: () => ({
        limit: async () => {
          if (table === items) return pending;
          if (projection?.stopRequested) return [{ stopRequested: requests >= stopAfter }];
          if (projection?.autoGenerateEmbeddings) return [{ autoGenerateEmbeddings: true }];
          return [{ name: "test" }];
        },
      }),
      innerJoin: () => ({ where: () => ({ orderBy: async () => [] }) }),
    }),
  }),
  update: (table: unknown) => ({
    set: (values: Record<string, unknown>) => ({
      where: async (conditions: Filter[]) => {
        if (table === items && values.processed) {
          const id = conditions.find((condition) => condition.key === "id")?.value;
          pending = pending.filter((item) => item.id !== id);
        }
      },
    }),
  }),
  execute: async () => [],
};

mock.module("@streamystats/database", () => ({ db, items, itemPeople, people, servers }));
mock.module("drizzle-orm", () => ({
  eq: (key: string, value: unknown) => ({ key, value }),
  and: (...conditions: Filter[]) => conditions,
  sql: Object.assign(() => ({}), { raw: () => ({}) }),
}));
mock.module("openai", () => ({ default: class OpenAI {} }));
mock.module("axios", () => ({
  default: {
    post: async (url: string) => {
      if (!url.endsWith("/api/embed")) return {};
      requests++;
      if (mode === "offline" || mode === "stop" || (mode === "recover" && requests % 5 !== 0)) {
        throw new Error("provider unavailable");
      }
      const vector = mode === "invalid" ? [] : mode === "wrong-dimension" ? [1] : [1, 2];
      return { data: { embeddings: [vector] } };
    },
  },
}));
mock.module("../../utils/sleep", () => ({
  sleep: async (ms: number) => {
    delays.push(ms);
  },
}));
mock.module("../job-logger", () => ({
  logJobResult: async (_id: string, _name: string, status: string, result: unknown) => {
    statuses.push(status);
    resultMessage = result;
  },
}));

const { generateItemEmbeddingsJob } = await import("../embedding-jobs");

type TestJob = Parameters<typeof generateItemEmbeddingsJob>[0];
const job = {
  id: "test",
  data: {
    serverId: 1,
    provider: "ollama",
    config: { baseUrl: "http://example.invalid", model: "fixture", dimensions: 2 },
    manualStart: true,
  },
} as TestJob;

function reset(nextMode: typeof mode, stop = 20, count = 1) {
  pending = Array.from({ length: count }, (_, i) => ({
    id: String(i),
    serverId: 1,
    name: "test item",
    type: "Movie",
  }));
  requests = 0;
  mode = nextMode;
  stopAfter = stop;
  delays.length = 0;
  statuses.length = 0;
  resultMessage = null;
}

reset("offline");
await assert.rejects(generateItemEmbeddingsJob(job), /failed repeatedly.*provider unavailable/i);
assert.equal(requests, 5);
assert.equal(pending.length, 1, "failed items remain pending");
assert.equal(statuses.at(-1), "failed");
assert.deepEqual(delays, [500, 1_000, 2_000, 4_000], "failure retries should back off");

reset("recover", 20, 2);
const recovered = await generateItemEmbeddingsJob(job);
assert.equal(recovered.processed, 2);
assert.equal(requests, 10);
assert.equal(pending.length, 0);

reset("invalid");
await assert.rejects(generateItemEmbeddingsJob(job), /failed repeatedly.*invalid/i);
assert.equal(requests, 5);
assert.equal(pending.length, 1);

reset("wrong-dimension");
await assert.rejects(generateItemEmbeddingsJob(job), /dimension mismatch/i);
assert.equal(requests, 1);
assert.equal(pending.length, 1);

reset("stop", 2);
const stopped = await generateItemEmbeddingsJob(job);
assert.equal(stopped.stopped, true);
assert.equal(requests, 2);
assert.equal(statuses.at(-1), "completed");
assert.ok(resultMessage);
