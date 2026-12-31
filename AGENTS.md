# Aster
- Go and React. Unit tests only, colocated. No integration or E2E suites. No credentials or deployment changes.
- PostgreSQL only. Each feature owns its schema and idempotent SQL migrations. Config via process environment only.
- Each provider exposes New(*pgxpool.Pool) content.Provider. Nil pool means offline demo using explicit fixtures, no external calls. Register gets /api/v1 group; add own routes. Candidates(ctx, search) returns bounded public items for discovery. Globally unique stable IDs prefixed by kind. Never expose private feeds. Refresh called by scheduler.
- Module directories under server/internal. Only edit assigned modules. API, scheduler, web shell, root configs and integration owned by lead.
- UI calls same origin /api/v1. Item kinds news, social, jobs, books. Content details are category-specific.
