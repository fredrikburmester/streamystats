import {
  db,
  type Item,
  itemPeople,
  items,
  people,
  servers,
} from "@streamystats/database";
import axios from "axios";
import { and, eq, notInArray, sql } from "drizzle-orm";
import OpenAI from "openai";
import type { PgBossJob } from "../types/job-status";
import { sleep } from "../utils/sleep";
import { TIMEOUT_CONFIG } from "./config";
import { isUnsupportedDimensionsParamError } from "./embedding-errors";
import { logJobResult } from "./job-logger";

// Embedding configuration passed from job data
interface EmbeddingConfig {
  baseUrl: string;
  apiKey?: string;
  model: string;
  dimensions: number;
}

// Job data for embedding generation
// provider and config are optional to support scheduled jobs that omit them;
// the handler will fetch them from the DB using serverId in that case.
interface GenerateItemEmbeddingsJobData {
  serverId: number;
  provider?: "openai-compatible" | "openai" | "ollama" | "voyage" | "gemini";
  config?: EmbeddingConfig;
  manualStart?: boolean;
}

// Default config values
const DEFAULT_MAX_TEXT_LENGTH = 8000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RATE_LIMIT_DELAY = 500;
const DEFAULT_EMBEDDING_DIMENSIONS = 1536;
const ITEMS_PER_BATCH = 100; // Items to fetch from DB at a time
const API_BATCH_SIZE = 20; // Items to send to embedding API at once
const MAX_CONSECUTIVE_BATCH_FAILURES = 5;

// Track if index has been ensured this session (per dimension)
const indexEnsuredForDimension = new Set<number>();

/**
 * Normalize an embedding provider string to the canonical internal value.
 * Throws a clear error for any unrecognized value so bad data fails fast.
 */
function normalizeEmbeddingProvider(
  raw: string,
  source: string
): "openai-compatible" | "ollama" | "voyage" | "gemini" {
  switch (raw) {
    case "openai":
    case "openai-compatible":
      return "openai-compatible";
    case "ollama":
      return "ollama";
    case "voyage":
      return "voyage";
    case "gemini":
      return "gemini";
    default:
      throw new Error(`Unsupported embedding provider from ${source}: ${raw}`);
  }
}

function sanitizeErrorMessage(message: string): string {
  // postgres-js style errors can include the full parameter list. For embeddings that's a 1536-length
  // vector which is noisy and can bloat logs.
  if (message.includes("Failed query:") && message.includes("params:")) {
    const beforeParams = message.split("params:")[0]?.trimEnd() ?? message;
    return `${beforeParams}\nparams: [redacted]`;
  }

  // Safety net: cap extremely long messages to avoid log spam.
  const MAX_LEN = 2000;
  if (message.length > MAX_LEN) {
    return `${message.slice(0, MAX_LEN)}…[truncated]`;
  }

  return message;
}

function getErrorMessage(error: unknown): string {
  if (!error) return "Unknown error";
  if (error instanceof Error) return sanitizeErrorMessage(error.message);
  try {
    return sanitizeErrorMessage(JSON.stringify(error));
  } catch {
    return sanitizeErrorMessage(String(error));
  }
}

function getHttpStatus(error: unknown): number | null {
  const anyErr = error as { status?: unknown; response?: { status?: unknown } };
  if (typeof anyErr?.status === "number") return anyErr.status;
  if (typeof anyErr?.response?.status === "number") return anyErr.response.status;
  return null;
}

function getRequestId(error: unknown): string | null {
  const anyErr = error as {
    request_id?: unknown;
    headers?: Record<string, unknown>;
    response?: { headers?: Record<string, unknown> };
  };

  if (typeof anyErr?.request_id === "string") return anyErr.request_id;

  const headers = anyErr?.headers ?? anyErr?.response?.headers ?? null;
  if (!headers) return null;

  const raw =
    headers["x-request-id"] ??
    headers["X-Request-Id"] ??
    headers["request-id"] ??
    headers["Request-Id"];
  return typeof raw === "string" ? raw : null;
}

function getOpenAIErrorInfo(error: unknown): {
  status: number | null;
  type: string | null;
  code: string | null;
  message: string;
  requestId: string | null;
} {
  const anyErr = error as {
    error?: { type?: unknown; code?: unknown; message?: unknown };
  };
  return {
    status: getHttpStatus(error),
    type: typeof anyErr?.error?.type === "string" ? anyErr.error.type : null,
    code: typeof anyErr?.error?.code === "string" ? anyErr.error.code : null,
    message:
      typeof anyErr?.error?.message === "string"
        ? anyErr.error.message
        : getErrorMessage(error),
    requestId: getRequestId(error),
  };
}

function toPgVectorLiteral(value: number[]): string {
  return `[${value.join(",")}]`;
}

/**
 * Check if stop has been requested for a server.
 * Uses the embeddingStopRequested field on the servers table.
 */
async function isStopRequested(serverId: number): Promise<boolean> {
  const result = await db
    .select({ stopRequested: servers.embeddingStopRequested })
    .from(servers)
    .where(eq(servers.id, serverId))
    .limit(1);
  return result[0]?.stopRequested === true;
}

/**
 * Clear the stop flag for a server.
 * Called when starting embeddings.
 */
export async function clearStopFlag(serverId: number): Promise<void> {
  await db
    .update(servers)
    .set({ embeddingStopRequested: false })
    .where(eq(servers.id, serverId));
}

/**
 * Set the stop flag for a server.
 * The running job will check this and stop.
 */
export async function setStopFlag(serverId: number): Promise<void> {
  await db
    .update(servers)
    .set({ embeddingStopRequested: true })
    .where(eq(servers.id, serverId));
}

/**
 * Clear the in-memory embedding index cache.
 * Call this when embeddings are cleared to ensure the index
 * is properly recreated on next embedding generation.
 */
export function clearEmbeddingIndexCache(): void {
  indexEnsuredForDimension.clear();
}

/**
 * Ensure HNSW index exists for the given embedding dimension.
 */
async function ensureEmbeddingIndex(dimensions: number): Promise<void> {
  if (indexEnsuredForDimension.has(dimensions)) {
    return;
  }

  // pgvector HNSW index has a max of 2000 dimensions
  if (dimensions > 2000) {
    console.info(
      `[embeddings-index] dimensions=${dimensions} action=skip reason=exceedsMaxDimensions`
    );
    await db.execute(sql`DROP INDEX IF EXISTS items_embedding_idx`);
    indexEnsuredForDimension.add(dimensions);
    return;
  }

  try {
    const existingIndex = await db.execute<{
      indexname: string;
      indexdef: string;
      indisvalid: boolean;
    }>(sql`
      SELECT i.relname AS indexname, pg_get_indexdef(i.oid) AS indexdef, ix.indisvalid
      FROM pg_class i
      JOIN pg_index ix ON i.oid = ix.indexrelid
      JOIN pg_class t ON t.oid = ix.indrelid
      WHERE t.relname = 'items' AND i.relname = 'items_embedding_idx'
    `);

    if (existingIndex.length > 0) {
      const { indexdef: indexDef, indisvalid: isValid } = existingIndex[0];
      const dimensionMatch = indexDef.match(/vector\((\d+)\)/);
      const hasPartialPredicate = indexDef.includes("vector_dims");
      if (
        isValid &&
        dimensionMatch &&
        parseInt(dimensionMatch[1]) === dimensions &&
        hasPartialPredicate
      ) {
        indexEnsuredForDimension.add(dimensions);
        return;
      }
      console.info(
        `[embeddings-index] dimensions=${dimensions} action=dropExisting reason=${
          !isValid
            ? "invalidIndex"
            : !hasPartialPredicate
              ? "missingPartialPredicate"
              : "dimensionMismatch"
        }`
      );
      await db.execute(sql`DROP INDEX IF EXISTS items_embedding_idx`);
    }

    console.info(
      `[embeddings-index] dimensions=${dimensions} action=create method=hnsw`
    );
    await db.execute(sql`
      CREATE INDEX CONCURRENTLY IF NOT EXISTS items_embedding_idx
      ON items
      USING hnsw ((embedding::vector(${sql.raw(String(dimensions))})) vector_cosine_ops)
      WHERE embedding IS NOT NULL AND vector_dims(embedding) = ${sql.raw(String(dimensions))}
    `);
    indexEnsuredForDimension.add(dimensions);
  } catch (error) {
    console.warn("Could not create embedding index:", getErrorMessage(error));
  }
}

/**
 * Prepare item text for embedding.
 * Fetches people data from the normalized people/item_people tables.
 */
async function prepareTextForEmbedding(item: Item, serverId: number): Promise<string> {
  const parts: string[] = [];

  parts.push(`Title: ${item.name}`);
  if (item.originalTitle && item.originalTitle !== item.name) {
    parts.push(`Original Title: ${item.originalTitle}`);
  }
  if (item.seriesName) parts.push(`Series: ${item.seriesName}`);
  if (item.type) parts.push(`Type: ${item.type}`);
  if (item.overview) parts.push(`Overview: ${item.overview}`);
  if (item.genres?.length) parts.push(`Genres: ${item.genres.join(", ")}`);
  if (item.tags?.length) parts.push(`Tags: ${item.tags.join(", ")}`);
  if (item.productionYear) parts.push(`Year: ${item.productionYear}`);

  if (item.premiereDate) {
    try {
      const date = new Date(item.premiereDate).toISOString().split("T")[0];
      parts.push(`Premiere: ${date}`);
    } catch {
      // Ignore invalid dates
    }
  }

  if (item.officialRating) parts.push(`Rating: ${item.officialRating}`);
  if (item.communityRating)
    parts.push(`Community Rating: ${item.communityRating}`);
  if (item.seriesStudio) parts.push(`Studio: ${item.seriesStudio}`);

  if (item.runtimeTicks) {
    const minutes = Math.round(item.runtimeTicks / 10000000 / 60);
    if (minutes > 0) parts.push(`Runtime: ${minutes} minutes`);
  }

  // Fetch people from normalized tables (type is stored per item-person relationship)
  try {
    const itemPeopleData = await db
      .select({
        name: people.name,
        type: itemPeople.type,
        role: itemPeople.role,
      })
      .from(itemPeople)
      .innerJoin(
        people,
        and(
          eq(itemPeople.personId, people.id),
          eq(itemPeople.serverId, people.serverId)
        )
      )
      .where(and(eq(itemPeople.itemId, item.id), eq(itemPeople.serverId, item.serverId)))
      .orderBy(itemPeople.sortOrder);

    if (itemPeopleData.length > 0) {
      const directors = itemPeopleData
        .filter((p) => p.type === "Director")
        .map((p) => p.name);
      const cast = itemPeopleData
        .filter((p) => p.type === "Actor")
        .map((p) => `${p.name}${p.role ? ` as ${p.role}` : ""}`);
      const crew = itemPeopleData
        .filter((p) => p.type !== "Director" && p.type !== "Actor")
        .map((p) => `${p.name} (${p.type || "Crew"})`);

      if (directors.length) parts.push(`Directors: ${directors.join(", ")}`);
      if (cast.length) parts.push(`Cast: ${cast.slice(0, 15).join(", ")}`);
      if (crew.length) parts.push(`Crew: ${crew.slice(0, 10).join(", ")}`);
    }
  } catch {
    // Ignore errors fetching people
  }

  return parts.join("\n").substring(0, DEFAULT_MAX_TEXT_LENGTH);
}

/**
 * Process a batch of items using OpenAI-compatible API.
 */
async function processOpenAIBatch(
  client: OpenAI,
  batchItems: Item[],
  config: EmbeddingConfig,
  validateEmbedding: (raw: number[], itemId: string) => number[] | null,
  serverId: number
): Promise<{ processed: number; skipped: number; errors: number }> {
  let processed = 0;
  let skipped = 0;
  let errors = 0;
  let firstDbWriteError: string | null = null;

  const batchData: { item: Item; text: string }[] = [];
  const toSkip: Item[] = [];

  for (const item of batchItems) {
    const text = await prepareTextForEmbedding(item, serverId);
    if (text.trim()) {
      batchData.push({ item, text });
    } else {
      toSkip.push(item);
    }
  }

  // Mark items with no text as processed
  for (const item of toSkip) {
    await db
      .update(items)
      .set({ processed: true })
      .where(and(eq(items.id, item.id), eq(items.serverId, item.serverId)));
    skipped++;
  }

  if (batchData.length === 0) {
    return { processed, skipped, errors };
  }

  const texts = batchData.map((d) => d.text);
  let response: Awaited<ReturnType<typeof client.embeddings.create>>;
  try {
    response = await client.embeddings.create({
      model: config.model,
      input: texts,
      encoding_format: "float",
      ...(config.dimensions ? { dimensions: config.dimensions } : {}),
    });
  } catch (error) {
    // Some OpenAI-compatible providers (and some models) reject the optional `dimensions` param.
    // Retry once without it so the job can still proceed when embeddings are supported.
    if (config.dimensions && isUnsupportedDimensionsParamError(error)) {
      response = await client.embeddings.create({
        model: config.model,
        input: texts,
        encoding_format: "float",
      });
    } else {
      throw error;
    }
  }

  if (!response.data || response.data.length !== batchData.length) {
    throw new Error(
      `Invalid response: expected ${batchData.length} embeddings, got ${response.data?.length || 0}`
    );
  }

  for (let j = 0; j < batchData.length; j++) {
    const { item } = batchData[j];
    const embeddingData = response.data[j];

    if (!embeddingData?.embedding) {
      errors++;
      continue;
    }

    const embedding = validateEmbedding(embeddingData.embedding, item.id);
    if (!embedding) {
      errors++;
      continue;
    }

    try {
      const vectorLiteral = toPgVectorLiteral(embedding);
      await db
        .update(items)
        .set({ embedding: sql`${vectorLiteral}::vector`, processed: true })
        .where(and(eq(items.id, item.id), eq(items.serverId, item.serverId)));
      processed++;
    } catch (err) {
      if (!firstDbWriteError) {
        firstDbWriteError = getErrorMessage(err);
      }
      errors++;
    }
  }

  // If we got embeddings back but couldn't persist any of them, continuing will just rack up "errors"
  // and never make forward progress. Fail fast with the underlying DB error.
  if (processed === 0 && firstDbWriteError) {
    throw new Error(`Failed to persist embeddings to DB: ${firstDbWriteError}`);
  }

  return { processed, skipped, errors };
}

class OllamaPersistenceError extends Error {}

async function requestOllamaEmbedding(text: string, config: EmbeddingConfig): Promise<number[]> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (config.apiKey) {
    headers["Authorization"] = `Bearer ${config.apiKey}`;
  }

  const response = await axios.post(
    `${config.baseUrl}/api/embed`,
    {
      model: config.model,
      input: text,
      keep_alive: "5m",
      ...(config.dimensions ? { dimensions: config.dimensions } : {}),
    },
    { headers, timeout: TIMEOUT_CONFIG.DEFAULT }
  );

  const rawEmbedding = response.data.embeddings?.[0] || response.data.embedding;
  if (!rawEmbedding) {
    throw new Error("No embedding returned from Ollama");
  }
  return rawEmbedding;
}

/**
 * Tells failures that come from the items apart from a provider that is down:
 * one that still embeds a short text has a problem with those items only.
 */
async function isOllamaWorking(config: EmbeddingConfig): Promise<boolean> {
  try {
    const embedding = await requestOllamaEmbedding("test", config);
    return Array.isArray(embedding) && embedding.length > 0;
  } catch {
    return false;
  }
}

/**
 * Process a single item using Ollama API.
 */
async function processOllamaItem(
  item: Item,
  config: EmbeddingConfig,
  validateEmbedding: (raw: number[], itemId: string) => number[] | null,
  serverId: number
): Promise<{ processed: number; skipped: number; errors: number }> {
  const persist = async (embedding?: number[]) => {
    try {
      await db
        .update(items)
        .set(embedding
          ? { embedding: sql`${toPgVectorLiteral(embedding)}::vector`, processed: true }
          : { processed: true })
        .where(and(eq(items.id, item.id), eq(items.serverId, item.serverId)));
    } catch (error) {
      throw new OllamaPersistenceError(`Failed to persist embeddings to DB: ${getErrorMessage(error)}`);
    }
  };

  const text = await prepareTextForEmbedding(item, serverId);

  if (!text.trim()) {
    await persist();
    return { processed: 0, skipped: 1, errors: 0 };
  }

  const rawEmbedding = await requestOllamaEmbedding(text, config);
  const embedding = validateEmbedding(rawEmbedding, item.id);
  if (!embedding) {
    return { processed: 0, skipped: 0, errors: 1 };
  }

  await persist(embedding);
  return { processed: 1, skipped: 0, errors: 0 };
}

/**
 * Process a batch of items using Voyage AI API.
 * Voyage uses `output_dimension` instead of `dimensions` and does not support `encoding_format`.
 */
async function processVoyageBatch(
  batchItems: Item[],
  config: EmbeddingConfig,
  validateEmbedding: (raw: number[], itemId: string) => number[] | null,
  serverId: number
): Promise<{ processed: number; skipped: number; errors: number }> {
  let processed = 0;
  let skipped = 0;
  let errors = 0;
  let firstDbWriteError: string | null = null;

  const batchData: { item: Item; text: string }[] = [];
  const toSkip: Item[] = [];

  for (const item of batchItems) {
    const text = await prepareTextForEmbedding(item, serverId);
    if (text.trim()) {
      batchData.push({ item, text });
    } else {
      toSkip.push(item);
    }
  }

  for (const item of toSkip) {
    await db
      .update(items)
      .set({ processed: true })
      .where(and(eq(items.id, item.id), eq(items.serverId, item.serverId)));
    skipped++;
  }

  if (batchData.length === 0) {
    return { processed, skipped, errors };
  }

  const texts = batchData.map((d) => d.text);

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (config.apiKey) {
    headers["Authorization"] = `Bearer ${config.apiKey}`;
  }

  const payload: Record<string, unknown> = {
    model: config.model,
    input: texts,
    input_type: "document",
  };
  if (config.dimensions) {
    payload["output_dimension"] = config.dimensions;
  }

  const response = await axios.post(
    `${config.baseUrl}/embeddings`,
    payload,
    { headers, timeout: TIMEOUT_CONFIG.DEFAULT }
  );

  const responseData = response.data?.data as
    | Array<{ embedding: number[] }>
    | undefined;

  if (!responseData || responseData.length !== batchData.length) {
    throw new Error(
      `Invalid response: expected ${batchData.length} embeddings, got ${responseData?.length || 0}`
    );
  }

  for (let j = 0; j < batchData.length; j++) {
    const { item } = batchData[j];
    const embeddingData = responseData[j];

    if (!embeddingData?.embedding) {
      errors++;
      continue;
    }

    const embedding = validateEmbedding(embeddingData.embedding, item.id);
    if (!embedding) {
      errors++;
      continue;
    }

    try {
      const vectorLiteral = toPgVectorLiteral(embedding);
      await db
        .update(items)
        .set({ embedding: sql`${vectorLiteral}::vector`, processed: true })
        .where(and(eq(items.id, item.id), eq(items.serverId, item.serverId)));
      processed++;
    } catch (err) {
      if (!firstDbWriteError) {
        firstDbWriteError = getErrorMessage(err);
      }
      errors++;
    }
  }

  if (processed === 0 && firstDbWriteError) {
    throw new Error(`Failed to persist embeddings to DB: ${firstDbWriteError}`);
  }

  return { processed, skipped, errors };
}

/**
 * Process a batch of items using Gemini API.
 * Gemini uses a different API format than OpenAI.
 * Sends multiple embed requests and receives an aligned `embeddings` array.
 */
async function processGeminiBatch(
  batchItems: Item[],
  config: EmbeddingConfig,
  validateEmbedding: (raw: number[], itemId: string) => number[] | null,
  serverId: number
): Promise<{ processed: number; skipped: number; errors: number }> {
  let processed = 0;
  let skipped = 0;
  let errors = 0;
  let firstDbWriteError: string | null = null;

  const batchData: { item: Item; text: string }[] = [];
  const toSkip: Item[] = [];

  for (const item of batchItems) {
    const text = await prepareTextForEmbedding(item, serverId);
    if (text.trim()) {
      batchData.push({ item, text });
    } else {
      toSkip.push(item);
    }
  }

  // Mark items with no text as processed
  for (const item of toSkip) {
    await db
      .update(items)
      .set({ processed: true })
      .where(and(eq(items.id, item.id), eq(items.serverId, item.serverId)));
    skipped++;
  }

  if (batchData.length === 0) {
    return { processed, skipped, errors };
  }

  const model = config.model.startsWith("models/")
    ? config.model
    : `models/${config.model}`;
  const response = await axios.post(
    `${config.baseUrl.replace(/\/+$/, "")}/${model}:batchEmbedContents`,
    {
      requests: batchData.map(({ text }) => ({
        model,
        content: { parts: [{ text }] },
        taskType: "SEMANTIC_SIMILARITY",
        ...(config.dimensions
          ? { outputDimensionality: config.dimensions }
          : {}),
      })),
    },
    {
      headers: {
        "Content-Type": "application/json",
        ...(config.apiKey ? { "x-goog-api-key": config.apiKey } : {}),
      },
      timeout: TIMEOUT_CONFIG.DEFAULT,
    }
  );

  const embeddings = response.data?.embeddings as
    | Array<{ values?: number[] }>
    | undefined;
  if (!embeddings || embeddings.length !== batchData.length) {
    throw new Error(
      `Gemini embeddings length mismatch: expected ${batchData.length}, got ${embeddings?.length ?? 0}`
    );
  }

  // Process each embedding result
  for (let i = 0; i < batchData.length; i++) {
    const { item } = batchData[i];
    const rawEmbedding = embeddings[i]?.values;
    if (!rawEmbedding) {
      errors++;
      continue;
    }

    const embedding = validateEmbedding(rawEmbedding, item.id);
    if (!embedding) {
      errors++;
      continue;
    }

    try {
      const vectorLiteral = toPgVectorLiteral(embedding);
      await db
        .update(items)
        .set({ embedding: sql`${vectorLiteral}::vector`, processed: true })
        .where(and(eq(items.id, item.id), eq(items.serverId, item.serverId)));
      processed++;
    } catch (err) {
      if (!firstDbWriteError) {
        firstDbWriteError = getErrorMessage(err);
      }
      errors++;
    }
  }

  // If we got embeddings back but couldn't persist any of them, fail fast
  if (processed === 0 && firstDbWriteError) {
    throw new Error(`Failed to persist embeddings to DB: ${firstDbWriteError}`);
  }

  return { processed, skipped, errors };
}

/**
 * Main embedding job - single long-running job with internal batching.
 * Checks for stop flag between batches.
 */
export async function generateItemEmbeddingsJob(
  job: PgBossJob<GenerateItemEmbeddingsJobData>
) {
  const startTime = Date.now();
  const { serverId, provider: rawProvider, config: jobConfig, manualStart = false } = job.data;

  let provider: "openai-compatible" | "ollama" | "voyage" | "gemini" | undefined;
  let config: EmbeddingConfig | undefined = jobConfig;

  let totalProcessed = 0;
  let totalSkipped = 0;
  let totalErrors = 0;
  let lastHeartbeat = Date.now();
  let stopped = false;
  let consecutiveBatchFailures = 0;
  let lastBatchError: string | null = null;
  // Items the provider can't embed. They stay unprocessed, so without this the
  // next batch would start with them again and never get to the ones behind.
  const unembeddableIds = new Set<string>();
  const failingIds = new Set<string>();

  const serverMeta = await db
    .select({ name: servers.name })
    .from(servers)
    .where(eq(servers.id, serverId))
    .limit(1);
  const serverName = serverMeta[0]?.name ?? String(serverId);

  const sendHeartbeat = async () => {
    const now = Date.now();
    if (now - lastHeartbeat > 30000) {
      console.info(
        `[embeddings] server=${serverName} serverId=${serverId} action=heartbeat processed=${totalProcessed} skipped=${totalSkipped} errors=${totalErrors}`
      );
      lastHeartbeat = now;

      // Update job_results with heartbeat so UI knows job is still alive
      await logJobResult(
        job.id,
        "generate-item-embeddings",
        "processing",
        {
          serverId,
          provider,
          processed: totalProcessed,
          skipped: totalSkipped,
          errors: totalErrors,
          lastError: lastBatchError,
          lastHeartbeat: new Date().toISOString(),
        },
        Date.now() - startTime
      );
    }
  };

  try {
    // Resolve provider and config — scheduled jobs omit these fields so we
    // fetch them fresh from the DB here. This also means config is always
    // up-to-date even if the user changed it after the schedule was created.
    // All resolution is inside try so errors flow through structured logging.

    // Normalize provider from job data if present
    if (rawProvider != null) {
      provider = normalizeEmbeddingProvider(rawProvider, "job data");
    }

    // Fetch from DB if provider or config is missing
    if (!provider || !config?.baseUrl || !config?.model) {
      const serverConfig = await db
        .select({
          embeddingProvider: servers.embeddingProvider,
          embeddingBaseUrl: servers.embeddingBaseUrl,
          embeddingApiKey: servers.embeddingApiKey,
          embeddingModel: servers.embeddingModel,
          embeddingDimensions: servers.embeddingDimensions,
        })
        .from(servers)
        .where(eq(servers.id, serverId))
        .limit(1);

      const s = serverConfig[0];

      if (!s?.embeddingProvider || !s?.embeddingBaseUrl || !s?.embeddingModel) {
        throw new Error("Embedding provider not configured.");
      }

      provider = normalizeEmbeddingProvider(s.embeddingProvider, `database for server ${serverId}`);

      config = {
        baseUrl: s.embeddingBaseUrl,
        apiKey: s.embeddingApiKey ?? undefined,
        model: s.embeddingModel,
        dimensions: s.embeddingDimensions ?? DEFAULT_EMBEDDING_DIMENSIONS,
      };
    }

    console.info(
      `[embeddings] server=${serverName} serverId=${serverId} action=start provider=${provider} model=${config.model} dimensions=${config.dimensions} baseUrl=${config.baseUrl}`
    );

    await logJobResult(
      job.id,
      "generate-item-embeddings",
      "processing",
      {
        serverId,
        provider,
        status: "starting",
        lastHeartbeat: new Date().toISOString(),
      },
      0
    );

    // Validate embedding dimensions
    const expectedDimensions = config.dimensions;
    let dimensionMismatchDetected = false;

    const validateEmbedding = (
      raw: number[],
      itemId: string
    ): number[] | null => {
      if (!Array.isArray(raw) || raw.length === 0) {
        console.error(`Invalid embedding for item ${itemId}`);
        return null;
      }
      if (raw.length !== expectedDimensions) {
        if (!dimensionMismatchDetected) {
          dimensionMismatchDetected = true;
          throw new Error(
            `Dimension mismatch: model outputs ${raw.length}, configured for ${expectedDimensions}. ` +
              `Update dimension setting to ${raw.length}.`
          );
        }
        return null;
      }
      return raw;
    };

    // Create OpenAI client if needed
    let openaiClient: OpenAI | null = null;
    if (provider === "openai-compatible") {
      const apiKey = config.apiKey?.trim();
      console.info(
        `[embeddings] server=${serverName} serverId=${serverId} action=authConfigured provider=${provider} apiKeyPresent=${Boolean(
          apiKey && apiKey.length > 0
        )}`
      );
      openaiClient = new OpenAI({
        // Trim to avoid copy/paste whitespace/newline issues causing 401s.
        apiKey: apiKey && apiKey.length > 0 ? apiKey : "not-needed",
        baseURL: config.baseUrl,
        timeout: TIMEOUT_CONFIG.DEFAULT,
        maxRetries: DEFAULT_MAX_RETRIES,
      });
    }

    // Main processing loop - fetch and process batches until done or stopped
    while (true) {
      // Check for stop flag at the start of each batch
      if (await isStopRequested(serverId)) {
        console.info(
          `[embeddings] server=${serverName} serverId=${serverId} action=stopped processed=${totalProcessed}`
        );
        stopped = true;
        break;
      }

      // Check if we should continue (manual start or auto-embeddings enabled)
      const serverCheck = await db
        .select({ autoGenerateEmbeddings: servers.autoGenerateEmbeddings })
        .from(servers)
        .where(eq(servers.id, serverId))
        .limit(1);

      const autoEnabled = serverCheck[0]?.autoGenerateEmbeddings === true;
      if (!manualStart && !autoEnabled) {
        console.info(
          `[embeddings] server=${serverName} serverId=${serverId} action=paused reason=autoDisabled processed=${totalProcessed}`
        );
        break;
      }

      // Fetch next batch of unprocessed items
      const batch = await db
        .select()
        .from(items)
        .where(
          and(
            eq(items.serverId, serverId),
            eq(items.processed, false),
            sql`${items.type} IN ('Movie', 'Series')`,
            unembeddableIds.size > 0 ? notInArray(items.id, [...unembeddableIds]) : undefined
          )
        )
        .limit(ITEMS_PER_BATCH);

      if (batch.length === 0) {
        console.info(
          `[embeddings] server=${serverName} serverId=${serverId} action=completed processed=${totalProcessed} skipped=${totalSkipped} errors=${totalErrors} unembeddable=${unembeddableIds.size}`
        );
        break;
      }

      await sendHeartbeat();

      // Process the batch
      if (provider === "openai-compatible" && openaiClient) {
        // Process in smaller API batches
        for (let i = 0; i < batch.length; i += API_BATCH_SIZE) {
          // Check stop flag between API calls
          if (await isStopRequested(serverId)) {
            stopped = true;
            break;
          }

          const apiBatch = batch.slice(i, i + API_BATCH_SIZE);
          try {
            const result = await processOpenAIBatch(
              openaiClient,
              apiBatch,
              config,
              validateEmbedding,
              serverId
            );
            totalProcessed += result.processed;
            totalSkipped += result.skipped;
            totalErrors += result.errors;
            consecutiveBatchFailures = 0;
            lastBatchError = null;
          } catch (batchError) {
            if (batchError instanceof Error) {
              if (batchError.message.includes("rate_limit")) {
                throw new Error("Rate limit exceeded. Please try again later.");
              }
              if (batchError.message.includes("insufficient_quota")) {
                throw new Error("Quota exceeded. Please check billing.");
              }
              if (
                batchError.message.includes("invalid_api_key") ||
                getHttpStatus(batchError) === 401
              ) {
                const info = getOpenAIErrorInfo(batchError);
                throw new Error(
                  `Embeddings provider returned 401 (unauthorized). ` +
                    `baseUrl=${config.baseUrl} ` +
                    `type=${info.type ?? "unknown"} code=${info.code ?? "unknown"} ` +
                    `requestId=${info.requestId ?? "unknown"} ` +
                    `message=${info.message}`
                );
              }
              // Dimension mismatch should propagate
              if (batchError.message.includes("Dimension mismatch")) {
                throw batchError;
              }
              // Deterministic failures (DB schema/extension issues) should fail fast.
              if (batchError.message.includes("Failed to persist embeddings to DB")) {
                throw batchError;
              }
            }
            consecutiveBatchFailures++;
            lastBatchError = getErrorMessage(batchError);
            console.error(
              `[embeddings] server=${serverName} serverId=${serverId} action=batchError provider=${provider} model=${config.model} baseUrl=${config.baseUrl} consecutiveFailures=${consecutiveBatchFailures} error=${lastBatchError}`
            );
            totalErrors += apiBatch.length;

            // Avoid infinite loops when provider/config is invalid (e.g. wrong model/baseUrl).
            if (consecutiveBatchFailures >= MAX_CONSECUTIVE_BATCH_FAILURES) {
              throw new Error(
                `Embeddings failed repeatedly (${consecutiveBatchFailures} consecutive batch failures). Last error: ${lastBatchError}`
              );
            }
          }

          await sleep(DEFAULT_RATE_LIMIT_DELAY);
        }
      } else if (provider === "voyage") {
        // Process in smaller API batches (same pattern as openai-compatible)
        for (let i = 0; i < batch.length; i += API_BATCH_SIZE) {
          if (await isStopRequested(serverId)) {
            stopped = true;
            break;
          }

          const apiBatch = batch.slice(i, i + API_BATCH_SIZE);
          try {
            const result = await processVoyageBatch(
              apiBatch,
              config,
              validateEmbedding,
              serverId
            );
            totalProcessed += result.processed;
            totalSkipped += result.skipped;
            totalErrors += result.errors;
            consecutiveBatchFailures = 0;
            lastBatchError = null;
          } catch (batchError) {
            if (batchError instanceof Error) {
              if (getHttpStatus(batchError) === 401) {
                throw new Error(
                  `Voyage API returned 401 (unauthorized). Check your API key.`
                );
              }
              if (batchError.message.includes("Dimension mismatch")) {
                throw batchError;
              }
              if (batchError.message.includes("Failed to persist embeddings to DB")) {
                throw batchError;
              }
            }
            consecutiveBatchFailures++;
            lastBatchError = getErrorMessage(batchError);
            console.error(
              `[embeddings] server=${serverName} serverId=${serverId} action=batchError provider=${provider} model=${config.model} baseUrl=${config.baseUrl} consecutiveFailures=${consecutiveBatchFailures} error=${lastBatchError}`
            );
            totalErrors += apiBatch.length;

            if (consecutiveBatchFailures >= MAX_CONSECUTIVE_BATCH_FAILURES) {
              throw new Error(
                `Embeddings failed repeatedly (${consecutiveBatchFailures} consecutive batch failures). Last error: ${lastBatchError}`
              );
            }
          }

          await sleep(DEFAULT_RATE_LIMIT_DELAY);
        }
      } else if (provider === "ollama") {
        for (const item of batch) {
          // Check before each item so a stopped job does not keep retrying.
          if (await isStopRequested(serverId)) {
            stopped = true;
            break;
          }

          let itemFailure: string | null = null;
          try {
            const result = await processOllamaItem(item, config, validateEmbedding, serverId);
            totalProcessed += result.processed;
            totalSkipped += result.skipped;
            if (result.processed + result.skipped === 0) {
              itemFailure = "Invalid embedding returned from Ollama";
            }
          } catch (itemError) {
            if (
              itemError instanceof OllamaPersistenceError ||
              (itemError instanceof Error && itemError.message.includes("Dimension mismatch"))
            ) {
              throw itemError;
            }
            itemFailure = getErrorMessage(itemError);
          }

          if (itemFailure !== null) {
            // A different worker may have finished this item while the request was in flight.
            const current = await db
              .select({ processed: items.processed })
              .from(items)
              .where(and(eq(items.id, item.id), eq(items.serverId, item.serverId)))
              .limit(1);
            if (!current.length || current[0]?.processed) {
              continue;
            }
            totalErrors++;
            // Failed items remain unprocessed and will be fetched again. Bound
            // consecutive failures just as we do for the other providers.
            consecutiveBatchFailures++;
            lastBatchError = itemFailure;
            failingIds.add(item.id);
            await sendHeartbeat();
            if (consecutiveBatchFailures >= MAX_CONSECUTIVE_BATCH_FAILURES) {
              if (await isOllamaWorking(config)) {
                console.warn(
                  `[embeddings] server=${serverName} serverId=${serverId} action=skipUnembeddable count=${failingIds.size} error=${lastBatchError}`
                );
                for (const id of failingIds) unembeddableIds.add(id);
                failingIds.clear();
                consecutiveBatchFailures = 0;
                continue;
              }
              throw new Error(
                `Embeddings failed repeatedly (${consecutiveBatchFailures} consecutive item failures). Last error: ${lastBatchError}`
              );
            }
            await sleep(DEFAULT_RATE_LIMIT_DELAY * 2 ** (consecutiveBatchFailures - 1));
          } else {
            consecutiveBatchFailures = 0;
            lastBatchError = null;
            failingIds.clear();
            await sleep(100);
          }
        }
      } else if (provider === "gemini") {
        for (let i = 0; i < batch.length; i += API_BATCH_SIZE) {
          // Check stop flag between API calls
          if (await isStopRequested(serverId)) {
            stopped = true;
            break;
          }

          const apiBatch = batch.slice(i, i + API_BATCH_SIZE);
          try {
            const result = await processGeminiBatch(
              apiBatch,
              config,
              validateEmbedding,
              serverId
            );
            totalProcessed += result.processed;
            totalSkipped += result.skipped;
            totalErrors += result.errors;
            consecutiveBatchFailures = 0;
            lastBatchError = null;
          } catch (batchError) {
            if (batchError instanceof Error) {
              if (batchError.message.includes("rate_limit") || batchError.message.includes("RATE_LIMIT")) {
                throw new Error("Rate limit exceeded. Please try again later.");
              }
              if (batchError.message.includes("quota") || batchError.message.includes("QUOTA")) {
                throw new Error("Quota exceeded. Please check billing.");
              }
              if (
                batchError.message.includes("API_KEY_INVALID") ||
                getHttpStatus(batchError) === 401 ||
                getHttpStatus(batchError) === 403
              ) {
                throw new Error(
                  `Gemini API authentication failed. Please check your API key. Error: ${batchError.message}`
                );
              }
              // Dimension mismatch should propagate
              if (batchError.message.includes("Dimension mismatch")) {
                throw batchError;
              }
              // Deterministic failures (DB schema/extension issues) should fail fast.
              if (batchError.message.includes("Failed to persist embeddings to DB")) {
                throw batchError;
              }
            }
            consecutiveBatchFailures++;
            lastBatchError = getErrorMessage(batchError);
            console.error(
              `[embeddings] server=${serverName} serverId=${serverId} action=batchError provider=${provider} model=${config.model} baseUrl=${config.baseUrl} consecutiveFailures=${consecutiveBatchFailures} error=${lastBatchError}`
            );
            totalErrors += apiBatch.length;

            // Avoid infinite loops when provider/config is invalid (e.g. wrong model/baseUrl).
            if (consecutiveBatchFailures >= MAX_CONSECUTIVE_BATCH_FAILURES) {
              throw new Error(
                `Embeddings failed repeatedly (${consecutiveBatchFailures} consecutive batch failures). Last error: ${lastBatchError}`
              );
            }
          }

          await sleep(DEFAULT_RATE_LIMIT_DELAY);
        }
      } else {
        throw new Error(`Unsupported provider: ${provider}`);
      }

      if (stopped) break;
    }

    // Ensure index exists if we processed any items
    if (totalProcessed > 0) {
      await ensureEmbeddingIndex(config.dimensions);
    }

    // Revalidate recommendations cache if we completed (not stopped)
    if (!stopped && totalProcessed > 0) {
      try {
        const nextjsUrl = process.env.NEXTJS_URL || "http://localhost:3000";
        const internalKey =
          process.env.INTERNAL_API_KEY || process.env.SESSION_SECRET;
        await axios.post(
          `${nextjsUrl}/api/revalidate-recommendations`,
          {
            serverId,
          },
          {
            headers: internalKey ? { "x-internal-key": internalKey } : {},
          }
        );
        console.info(
          `[embeddings] server=${serverName} serverId=${serverId} action=revalidatedCache`
        );
      } catch {
        // Non-critical
      }
    }

    // Clear stop flag after job completes
    await clearStopFlag(serverId);

    const processingTime = Date.now() - startTime;
    await logJobResult(
      job.id,
      "generate-item-embeddings",
      "completed",
      {
        serverId,
        provider,
        processed: totalProcessed,
        skipped: totalSkipped,
        errors: totalErrors,
        stopped,
      },
      processingTime
    );

    return {
      success: true,
      processed: totalProcessed,
      skipped: totalSkipped,
      errors: totalErrors,
      stopped,
    };
  } catch (error) {
    const processingTime = Date.now() - startTime;
    console.error(`Embedding job failed for server ${serverId}: ${getErrorMessage(error)}`);

    // Clear stop flag on failure too
    await clearStopFlag(serverId);

    await logJobResult(
      job.id,
      "generate-item-embeddings",
      "failed",
      {
        serverId,
        provider,
        processed: totalProcessed,
        error: error instanceof Error ? error.message : String(error),
      },
      processingTime,
      error instanceof Error ? error : undefined
    );
    throw error;
  }
}
