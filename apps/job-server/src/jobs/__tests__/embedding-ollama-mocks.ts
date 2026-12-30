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

export let pending: Array<{ id: string; serverId: number; name: string; type: string }> = [];
export let requests = 0;
let stopAfter = 20;
let mode:
  | "offline"
  | "recover"
  | "invalid"
  | "wrong-dimension"
  | "stop"
  | "db-error"
  | "overlap"
  | "bad-items";
export const delays: number[] = [];
export const statuses: string[] = [];
export let resultMessage: unknown = null;

type Filter = { key: string; value?: unknown; excluded?: string[] };
const db = {
  select: (projection?: Record<string, unknown>) => ({
    from: (table: unknown) => ({
      where: (conditions: Filter[] | Filter) => ({
        limit: async () => {
          if (table === items) {
            if (projection?.processed) {
              const filters = Array.isArray(conditions) ? conditions : [conditions];
              const id = filters.find((condition) => condition.key === "id")?.value;
              return [{ processed: !pending.some((item) => item.id === id) }];
            }
            const filters = (Array.isArray(conditions) ? conditions : [conditions]).filter(Boolean);
            const excluded = filters.find((condition) => condition.excluded)?.excluded ?? [];
            return pending.filter((item) => !excluded.includes(item.id));
          }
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
          if (mode === "db-error") throw new Error("database unavailable");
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
  notInArray: (key: string, excluded: string[]) => ({ key, excluded }),
  and: (...conditions: Filter[]) => conditions,
  sql: Object.assign(() => ({}), { raw: () => ({}) }),
}));
mock.module("openai", () => ({ default: class OpenAI {} }));
mock.module("axios", () => ({
  default: {
    post: async (url: string, body?: { input?: string }) => {
      if (!url.endsWith("/api/embed")) return {};
      requests++;
      if (mode === "overlap") {
        pending = pending.slice(1);
        throw new Error("provider unavailable");
      }
      if (mode === "bad-items" && body?.input?.includes("bad item")) {
        throw new Error("the input length exceeds the context length");
      }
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

export function reset(nextMode: typeof mode, stop = 20, count = 1, badItems = 0) {
  pending = Array.from({ length: count }, (_, i) => ({
    id: String(i),
    serverId: 1,
    name: i < badItems ? "bad item" : "test item",
    type: "Movie",
  }));
  requests = 0;
  mode = nextMode;
  stopAfter = stop;
  delays.length = 0;
  statuses.length = 0;
  resultMessage = null;
}
