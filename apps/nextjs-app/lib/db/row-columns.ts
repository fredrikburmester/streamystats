import {
  type Item,
  items,
  type Session,
  sessions,
  type User,
  users,
} from "@streamystats/database";
import { getTableColumns } from "drizzle-orm";

// Rows read for pages end up serialized into the RSC payload. An item's
// embedding (thousands of floats), its full Jellyfin DTO and its tsvector made
// list pages several megabytes, and no page reads them, so list queries leave
// them out.
const {
  embedding: _itemEmbedding,
  rawData: _itemRawData,
  searchVector: _itemSearchVector,
  ...itemSummaryColumns
} = getTableColumns(items);

const { rawData: _sessionRawData, ...sessionSummaryColumns } =
  getTableColumns(sessions);

const { searchVector: _userSearchVector, ...userSummaryColumns } =
  getTableColumns(users);

export { itemSummaryColumns, sessionSummaryColumns, userSummaryColumns };

export type ItemSummary = Omit<Item, "embedding" | "rawData" | "searchVector">;
export type SessionSummary = Omit<Session, "rawData">;
export type UserSummary = Omit<User, "searchVector">;
