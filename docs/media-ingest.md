# Local media catalog ingest

`POST /api/admin/media-ingest` imports a JSON export into the local `MediaItem`,
`MediaSeason`, `MediaEpisode`, and `MediaAsset` tables. It is a local feed
boundary: the server does not call UHD, Emby, or Jellyfin, and it does not fetch
URLs from the request. An administrator can upload a JSON file from the media
assets screen, or a local job can pass `file_path` beneath `MEDIA_INGEST_ROOT`.

The request fields are:

```json
{
  "provider": "snapshot | filesystem | emby | jellyfin",
  "source_key": "emby-main",
  "payload": { "complete": true, "items": [] },
  "reconcile_assets": true
}
```

`payload` is the preferred form for an uploaded export. `emby` and `jellyfin`
accept their `Items`/`MediaSources` names (`Movie`, `Series`, and `Episode`),
while `snapshot`/`filesystem` accept normalized `items` and `episodes` rows.
An item or episode may include `localId` when the export intentionally targets
an existing local catalogue row; otherwise a deterministic source-owned ID is
used.
Every playable version must provide a `playPath` (or an Emby/Jellyfin
`DirectStreamUrl`) and it is checked by
the same public-media URL policy as manual asset edits. Use a site-relative
path or a public HTTP(S) URL; private hosts and arbitrary protocols are
rejected.

Rows are deterministic per `(source_key, remote type, remote ID)`, so repeating
an export updates instead of duplicating. `MediaIngestBinding` records source
ownership. `reconcile_assets` requires `payload.complete: true` (and a
non-paginated snapshot), then removes only stale playback assets owned by the
same source key. It never removes catalogue titles, user state, or assets that
another source also owns. This conservative policy lets a second provider or a
manual admin edit coexist while a feed is being corrected.

The source key is an operator-controlled namespace, so use a stable value for
each server/library. Do not put credentials or upstream tokens in the export.

Regression: `node scripts/media-ingest-check.mjs` provisions a throwaway SQLite
database and applies the migrations, imports movie/series/episode assets, checks idempotent
re-import, then checks source-scoped reconcile and cross-source retention.
