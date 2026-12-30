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
