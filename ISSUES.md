# Open Bugs Tracker

## Critical / Data Integrity
- [x] **#379** Memory leak — RAM climbs from 300MB to 10-20GB over days, requires container restart *(Mostly resolved: session poller cleanup, SSE buffer limits, Next.js cache all fixed. Minor remaining leak in `serverIdCache` Map in items.ts but unlikely to cause massive growth.)*
- [x] **#154** Embedding retries blow up container — Failed embedding jobs retry endlessly, container grows to 70+GB disk *(Resolved: config validation before run, max 5 consecutive batch failures, error messages capped at 2000 chars, pg-boss retries limited to 1.)*
- [x] **#296** Watch history only tracks transcoded — Direct-play sessions not recorded in history *(Resolved: commit a1f68f6a fixed `isTranscoded` to handle both DirectPlay and DirectStream.)*
- [x] **#339** Broken with LegacyAuthorization disabled — Will break for all users on Jellyfin 10.12+ *(Resolved.)*
- [x] **#202** Removed item still exists with new ID — Item re-added to Jellyfin with different ID isn't re-indexed; sessions fail FK constraint *(Resolved: `checkAndMigrateDeletedItem()` matches by providerIds/stable attributes and migrates sessions. Deleted-items-cleanup provides secondary catch.)*
- [x] **#149** Import duplicates data — Re-importing same playback reporting file doubles sessions/stats *(Resolved: deterministic session ID from content hash replaces randomUUID(), onConflictDoNothing() now prevents duplicates on re-import.)*

## Authentication / Login
- [x] **#411** Login with Jellyfin credentials broken — AIO template on Unraid fails to authenticate *(Resolved by PR #447: migrated to MediaBrowser auth header.)*
- [x] **#410** Login errors (401 spam) — Suddenly unable to login; Jellyfin logs flooded with auth challenges *(Resolved by PR #447: migrated to MediaBrowser auth header.)*
- [ ] **#370** Can't stay logged in on multiple devices — Logging in on device B invalidates session on device A
- [ ] **#150** User page broken for email usernames — Users with `@` in name can't access their stats page
- [ ] **#216** User with `@` in name — Same root cause as #150, routing breaks on `@`

## Security / Information Leaks
- [ ] **#356** Library page leaks items to non-admin — Non-admin users see all libraries/items, not just their permitted ones
- [ ] **#180** Library view info leak (duplicate of #356) — Same issue, older report
- [ ] **#395** Security Dashboard false positives — Shows 500+ access events from countries blocked at network level

## Statistics / Data Accuracy
- [ ] **#407** Library exclusion changes watchtime totals — Excluding libraries changes total hours even when play counts stay the same
- [ ] **#383** Recommendations ignore library exclusions — Excluded libraries still appear in AI recommendations
- [ ] **#354** Top Actors counts wrong — Actors added to a series get credited for all episode plays, not just episodes they appeared in
- [ ] **#192** Transcoding info incorrect — Shows "everything is direct play" when transcoding is actually happening
- [ ] **#145** Codec Usage shows numbers instead of names — Dashboard transcoding chart displays indices instead of codec names
- [ ] **#361** Wrapped "Most Plays" is actually most time — Stat labeled "Most Plays of the Year" but sorted by watch time
- [ ] **#372** Wrapped counts pause/resume as rewatch — Pause/resume or screensaver events counted as separate plays
- [ ] **#240** Outlier data (episodes showing 20-30h) — Some single episodes show impossible watch times, no way to delete them
- [ ] **#195** Times off by timezone offset — Timestamps double-apply timezone offset (Jellyfin sends local, SS treats as UTC)

## Import / Migration
- [ ] **#374** Jellystat import FK constraint failures — Import fails when referenced items don't exist in items table
- [ ] **#350** No date on Jellystat import — Imported sessions show no date in history tab
- [ ] **#178** Can't import Jellystat after server delete — FK constraints prevent re-import after deleting and re-creating server
- [ ] **#163** Streamystats v2 backup import fails — Import endpoint returns "Invalid response"
- [ ] **#153** Negative playback values imported — Playback Reporting plugin exports `-2147483648` values that get imported

## Sync / Job Issues
- [ ] **#408** items-sync media_sources insert error — Batch insert into `media_sources` table fails
- [ ] **#376** Automatic embeddings fail, manual works — Scheduled embedding job errors with "provider not configured", but clicking Start Embedding works
- [ ] **#352** Embedding provider config doesn't persist — Ollama saves as "custom"; config lost between scheduled runs
- [ ] **#156** New Jellyfin users don't sync — Newly created Jellyfin users not picked up by user-sync
- [ ] **#133** Ollama uses wrong embed URL — Uses deprecated `/api/embeddings` instead of `/api/embed`
- [ ] **#420** Voyage AI embeddings fail — Dimensions parameter always sent but Voyage API doesn't accept it
- [ ] **#386** Recently added shows old items — Series added years ago appear in "recently added"

## UI / UX Bugs
- [ ] **#312** Dashboard breaks on mobile — Layout completely broken on mobile browsers
- [ ] **#291** Admin statistics toggle misplaced — Toggle overlaps/clips in collapsed sidebar (Firefox)
- [ ] **#400** People page button unresponsive — Button appears grayed out with no loading indicator
- [ ] **#364** Chart width/height -1 console error — Recharts logs "width(-1) height(-1) should be > 0" on Me page
- [ ] **#203** Album art weird padding in history — Audio items get movie poster aspect ratio instead of square
- [ ] **#340** History table filters broken on Me page — Filters don't work; also has unnecessary user filter on user-specific page
- [ ] **#206** Activity Log links use userId not username — Clicking user in activity log goes to wrong URL, redirects to dashboard
- [ ] **#205** Activity Log order broken after backup — Sorting wrong after PostgreSQL backup restore
- [ ] **#377** User avatars missing externally — Avatars not proxied, broken when using internal Jellyfin URL + external access
- [ ] **#360** Director not shown if also writer — Person with multiple roles only gets one role, director role lost

## Infrastructure / Deployment
- [ ] **#367** `FATAL: role "root" does not exist` — AIO healthcheck runs `pg_isready` as root instead of configured PG user
- [ ] **#384** Reverse proxy x-forwarded-host mismatch — Server Actions reject requests when proxy forwards different host header
- [ ] **#174** `Cannot find module './router-utils/filesystem'` — Next.js startup crash (likely version-specific)
- [ ] **#388** High CPU usage when idle — ~15% CPU on low-power hardware with no active users
- [ ] **#127** kerl submodule broken — Empty directory with no `.gitmodules` entry

## Possibly Stale / Needs Verification
- [ ] **#224** Sessions not linked to user after migration — FK broken after DB migration to another server
- [ ] **#134** Can't register server at onboarding — Old v1 compose file, may be outdated
- [ ] **#113** Can't start after installation — Old, minimal info, likely v1
- [ ] **#99** Watch Time Per Hour wrong timezone — Marked need-more-info
