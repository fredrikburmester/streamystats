# User merging

Draft plan. Assumptions: same-server accounts; reversible analytics grouping. Based on checkout `838c2c25`, inspected 2026-09-14. No feature implementation.

## Outcome

An admin combines multiple accounts belonging to one person. Their history, watchtime, and rankings appear under a chosen primary account. Accounts retain their original Jellyfin IDs; unlinking restores separate analytics, including playback recorded while merged.

Example: old account has 20 hours, replacement has 30. Merge displays one person with 50 hours. Another 5 hours on the replacement yields 55. Unlink restores 20 and 35. Server watchtime stays 55 throughout, with identical filters.

## Scope and behavior

- Admin-only merge management within one server. Include historical accounts still present in Streamystats after removal from Jellyfin.
- Group analytics: users table, user profiles, history filters, leaderboards, active-user counts, item viewers, client statistics, Wrapped, taste profiles, and recommendations.
- Choose the primary account for display name, avatar, and analytics URLs. Old member URLs resolve to that profile using a temporary redirect, so unlinking works immediately.
- Preserve original account attribution in playback details, live sessions, activity logs, and security views.
- Login, tokens, admin flags, library permissions, private watchlists, hidden recommendations, and inference preferences remain account-specific. Jellyfin writes and history mutations target explicitly authorized original accounts.
- Apply the actual viewer's library restrictions and each source account's statistics exclusions **before** grouping. An excluded account's history remains excluded. Merging changes neither exclusions nor permissions.
- No cross-server merging, automatic matching by name, Jellyfin account changes, or automatic session deduplication in this release.

## Existing implementation constraints

| Area | Evidence | Planning consequence |
| --- | --- | --- |
| Identity | `packages/database/src/schema.ts`: `users.id` is the external ID and global primary key; sessions and activities reference it | Add a separate grouping layer; preserve source rows and references |
| Sync | `apps/job-server/src/jellyfin/sync/users.ts` upserts fetched accounts by ID; does not remove absent users | Local grouping survives sync; deleted Jellyfin accounts can remain selectable |
| Ingestion | `apps/job-server/src/jobs/session-poller.ts` persists original user identity and durable active-session payloads | Keep capture and session identifiers unchanged; aggregate at read time |
| Reads | `apps/nextjs-app/lib/db/users.ts`, `history.ts`, `statistics.ts`, `wrapped.ts` filter/group directly by account ID | Centralize analytics identity resolution and convert all affected reads |
| Access | `apps/nextjs-app/lib/api-auth.ts`, `lib/db/exclusions.ts` distinguish server, actor, and viewer | Never substitute the primary account into authentication or permission checks |
| Caches | Taste, similarity, and Wrapped cache results for hours/days | Invalidate all affected results on merge, unlink, and primary changes |
| Import/export | Backup exports sessions and hidden recommendations; import nullifies missing user references | Extend backup format for grouping and retained historical members |

## Data model

Add `user_groups` with `id`, `server_id`, `primary_user_id`, `revision`, timestamps. Add `user_group_members` with `server_id`, `group_id`, `user_id`, timestamps. Ungrouped accounts need no membership row.

- One group per account; primary must belong to its group.
- Enforce same-server membership with composite foreign keys/unique constraints. Restrict deletion of referenced member accounts until explicitly unlinked; server deletion removes its groups.
- New groups require at least two distinct accounts. An existing target group may accept ungrouped accounts. Reject sources already belonging to another group in v1; UI directs the admin to unlink first.
- Unlink a non-primary member directly. To unlink the primary, first choose another primary. Dissolve groups reduced to one account.
- Record merge, unlink, and primary changes in an append-only audit table: actor ID/name, server, operation ID, before/after membership and primary, timestamp. Audit actor IDs must also support the existing system API-key identity if external management is added later.

Use transactions with deterministic member/group locking, revision checks, and a unique operation ID. Concurrent edits return a conflict; repeated successful requests return their original result. This avoids chains and partial merges.

## Shared query contract

Introduce an analytics-only module, separate from `getMe`, `getUserById`, and account lists used for settings/authentication:

- Resolve any member to `{ primaryUserId, memberUserIds, groupId }`, scoped to server.
- Single-profile reads filter original sessions by member IDs.
- Multi-profile queries join a one-row-per-account mapping and group/count by primary ID, falling back to the account ID. Group in SQL before sorting and pagination; avoid per-row membership lookups.
- Preserve each session exactly once. Recompute unique items, averages, date ranges, and streaks from combined history; do not add precomputed streaks or average averages.
- Distinguish person counts from raw account counts. Similarity excludes every member of the target group from candidates.
- Recommendations use combined viewing history, while hidden-item preferences and library permissions belong to the requesting account. Include viewer identity/access context in applicable cache keys.
- Add a server-wide analytics identity cache tag to every dependent cache, including nested caches and all Wrapped years. Mutations expire it after commit and refresh client queries/routes. Use installed Next.js documentation to select immediate-expiration APIs during implementation.

Keep security fingerprints and anomaly generation account-based. Analytics group membership grants no security-page or private-resource access. Separate aggregated read scopes from write scopes for mark-watched and inference controls.

## UI and API

Add an admin-only **Merge users** action to the Users page:

1. Select accounts; show name, shortened ID, last activity, existing grouping, and exclusion status. Identical names remain distinguishable.
2. Choose primary account. Preview member accounts, session counts, combined watchtime, and resulting profile. Explain that playback analytics become shared; permissions and private account data remain separate.
3. Confirm; return the group revision and navigate to the combined profile.
4. Profile shows **Merged accounts (N)**. Admin management supports adding accounts, changing primary, and unlinking with a preview.

Proposed server-scoped routes: `POST /api/servers/[serverId]/user-groups/preview`, `POST .../user-groups`, `PATCH .../user-groups/[groupId]`, and `DELETE .../user-groups/[groupId]/members/[userId]`. Use `requireAdmin(serverId)` for every management read/write, strict input validation, and origin protection for cookie-authenticated mutations. Commit revalidates membership; stale preview returns conflict. Playback counts may grow between preview and commit.

## Historical and backup boundaries

Existing local historical users are supported. Sessions with `userId = null` remain unattributed in v1; never infer ownership from a reused display name. A later repair flow can preview explicit mappings from retained external IDs, then handle rows without usable IDs separately. PlaybackReporting import currently can discard the missing external ID from both normalized user fields; this must be considered before promising recovery.

Extend backups with a format revision, group metadata, and minimal historical member identity records. Restore those records as inactive local identities without imported permissions, credentials, or admin flags; live Jellyfin sync remains authoritative. Validate server identity and member references before restoring groups. Legacy backups import with no groups. Conflicting memberships require an explicit mapping instead of silently overwriting the destination. Test a fresh-server restore containing a deleted historical member.

## Delivery sequence

1. **Schema and service:** generated migration, constraints, transactional operations, audit, shared resolver, API validation. No visible merge action yet.
2. **Analytics integration:** convert the complete read inventory, exclusions, caches, member URL handling, and recommendation scopes. Review SQL distinct counts and query plans on representative history sizes.
3. **Management and portability:** Users/profile UI, preview, unlink, primary selection, backup migration, API documentation. Expose the action only when integration is complete.
4. **Validation:** focused Bun tests and PostgreSQL integration tests; root typecheck, relevant Biome checks, production build; browser verification on desktop/mobile with admin and restricted accounts.

## Acceptance checks

- Example above holds across users, profile, filtered history, leaderboards, item viewers, Wrapped, and recommendations; server playback totals remain constant with identical filters.
- Distinct-person counts collapse correctly; combined-day streaks and weighted averages are correct; simultaneous/repeated sessions remain separate.
- Merge, live playback, sync, import retry, restart, then unlink preserve original attribution without duplicated/lost sessions.
- Excluded members stay excluded; restricted viewers cannot gain libraries, admin rights, private watchlists, or write access through the primary account.
- Reject cross-server IDs, self-only groups, duplicate memberships, stale revisions, unauthorized callers, and conflicting concurrent operations; retry is idempotent.
- Prewarmed caches update after merge/unlink/primary change; old URLs work before, during, and after grouping.
- Legacy backup import and fresh restore of merged historical users behave as specified.
- Large-history queries group before pagination, avoid join multiplication, and use indexed server/member lookups. Record measured timings rather than assuming acceptable performance.
