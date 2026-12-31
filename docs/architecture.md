# Aster through wave 3

## Processes and ownership

The API serves web/dist and the JSON API. Go providers implement the contract in [content](../server/internal/content/content.go). Each owns its source settings, feature queries and PostgreSQL tables. The [scheduler](../server/cmd/scheduler/main.go) runs refreshes independently with a 12-minute timeout. Jobs refresh hourly, news and social every 15 minutes, and books daily. Individual providers can skip a fetch when still current. News keeps a 30-day window and social a seven-day window. A fresh installation needs time to accumulate comparable observations.

Full owns provisioning, routing and host infrastructure. Production would use a dedicated Aster Neon project and Infisical production identity. No live infrastructure was provisioned for this branch. Blend and AI summaries are deferred. No SQLite, Workers or external model is needed.

## Routes

All relative paths below start at `/api/v1`. The API also serves `/ready` and the Google OAuth callback at `/auth/callback`.

| Route | Purpose |
| --- | --- |
| POST discovery/briefing | Rank public candidates using goals, interests, location and mutes supplied by the reader |
| GET discovery/search, discovery/trending | Cross-category search and positive trend signals with optional kind filter |
| GET news/articles, news/stories, news/sources, news/rss | Raw and grouped articles, catalog and RSS export |
| GET social/posts, social/topics, social/regions, social/activity | Posts, regional topics, article activity and optional explicit live search |
| GET jobs/search, jobs/sources, jobs/insights | Listing filters, daily summaries and 4, 8 or 12-week role comparisons |
| GET books/search, books/search/stream, books/providers | Fused catalog results, streaming updates and capabilities |
| POST books/access-options | Look up access links for a specific edition |
| GET auth/session, auth/google and POST auth/logout | Optional account access |
| GET and PUT me/reader | Versioned private reader state |
| POST me/feed | Signed-in private HTTPS feed refresh on demand |

## Reader data

Guests use local storage. Signed-in accounts use one versioned PostgreSQL JSONB document for preferences, reading state, saved snapshots, subscriptions and deliberate signals. This keeps initial synchronization atomic. It rewrites the document on each change, so monitor size before scaling. The request limit is 8 MiB. Older revisions and mismatched account IDs receive HTTP 409. Reload to get current data. Changes are synchronized on load and write. Guest and signed-in scopes remain separate unless the user explicitly imports the current guest profile. The import excludes searches, keeps existing account snapshots, and clears local guest data after a successful sync.

The API derives the account from the session cookie. The reader header guards against a session changing in another tab. Login uses GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and PUBLIC_URL. Only SHA-256 digests of random opaque session tokens are stored in PostgreSQL. Authentication is disabled until configured.

## Discovery

Public results are cached in process for five minutes using a digest of the exact request including preferences. Only identical profiles can reuse ranked results. Personal feeds and saves never enter the shared discovery cache. A visible reader checks periodically and offers new results without moving the current list. Private feed subscriptions refresh when opened.

Ranking uses explicit goals, topic terms, freshness and locations. Mentions in an article are labeled separately from job locations. A single custom topic or role entered during setup counts as an interest. The first three interests can request additional local book and job candidates. The briefing shows up to twenty items and up to three additional high-impact news items. Distinct outlets and headlines are a credibility heuristic. This is not an emergency alert service. Global trends use independent coverage estimates, distinct account activity, role growth and paired download counts. Scores differ in scale by category.

Suggestions use repeated deliberate searches and saved topics. Reading and scroll state never change interests. Muting a source or keyword suppresses matching cards. Saved snapshots are independent of collection retention.

## Configuration and limits

- LISTEN_ADDR defaults to 127.0.0.1:8080. ASTER_DEMO=1 disables all database access.
- DATABASE_URL and DATABASE_DIRECT_URL select the runtime and migration connections. If using distinct PostgreSQL roles, grant the runtime role access to the application schemas, tables and sequences. The book catalog sync additionally needs temporary tables.
- JOB_SOURCES can override default job boards. JOOBLE_API_KEY and OPENWEBNINJA_API_KEY enable credentialed sources. OPEN_LIBRARY_EMAIL is optional.
- Full library search calls catalog providers on demand. The general briefing uses the local Project Gutenberg mirror. Gathering content requires providers to accept requests. Account sign-in, migrations, real feed behavior, Neon capacity and browser interaction remain unverified by the unit suite.
