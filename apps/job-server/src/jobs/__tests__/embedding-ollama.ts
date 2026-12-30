import assert from "node:assert/strict";
import { pending, requests, delays, statuses, resultMessage, reset } from "./embedding-ollama-mocks";
import { generateItemEmbeddingsJob } from "../embedding-jobs";


type TestJob = Parameters<typeof generateItemEmbeddingsJob>[0];
const job: TestJob = {
  id: "test",
  name: "generate-item-embeddings",
  expireInSeconds: 3600,
  heartbeatSeconds: null,
  retryCount: 0,
  signal: new AbortController().signal,
  data: {
    serverId: 1,
    provider: "ollama",
    config: { baseUrl: "http://example.invalid", model: "fixture", dimensions: 2 },
    manualStart: true,
  },
};


reset("offline");
await assert.rejects(generateItemEmbeddingsJob(job), /failed repeatedly.*provider unavailable/i);
assert.equal(requests, 6, "five tries and one to see whether the provider works");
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
assert.equal(requests, 6);
assert.equal(pending.length, 1);

reset("wrong-dimension");
await assert.rejects(generateItemEmbeddingsJob(job), /dimension mismatch/i);
assert.equal(requests, 1);
assert.equal(pending.length, 1);

reset("stop", 1, 3);
const stopped = await generateItemEmbeddingsJob(job);
assert.equal(stopped.stopped, true);
assert.equal(requests, 1);
assert.equal(pending.length, 3);
assert.equal(statuses.at(-1), "completed");
assert.ok(resultMessage);

reset("db-error");
await assert.rejects(generateItemEmbeddingsJob(job), /Failed to persist embeddings to DB.*database unavailable/i);
assert.equal(requests, 1);
assert.equal(pending.length, 1);
assert.deepEqual(delays, []);

reset("overlap", 20, 6);
const overlap = await generateItemEmbeddingsJob(job);
assert.equal(overlap.success, true);
assert.equal(requests, 6);
assert.equal(pending.length, 0);
assert.equal(overlap.errors, 0);

// Items the provider refuses don't keep the ones behind them waiting
const logged: unknown[] = [];
const { error: logError, warn: logWarn } = console;
console.error = (...args: unknown[]) => logged.push(...args);
console.warn = (...args: unknown[]) => logged.push(...args);
reset("bad-items", 1_000, 15, 12);
const withBadItems = await generateItemEmbeddingsJob(job);
assert.equal(withBadItems.success, true);
assert.equal(withBadItems.processed, 3, "every other item is embedded");
assert.equal(pending.length, 12, "the refused items stay for a later run");
assert.ok(requests < 40, `the run ends, after ${requests} requests`);

reset("offline");
await assert.rejects(generateItemEmbeddingsJob(job));
console.error = logError;
console.warn = logWarn;
assert.ok(logged.length > 0);
assert.ok(logged.every((value) => typeof value === "string"), "no raw error objects in the log");
