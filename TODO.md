# Aster remaining work

The local demo uses sample data. Production uses a dedicated Neon database. See [the architecture](docs/architecture.md) for implemented behavior and [the README](README.md) for local commands. Keep automated coverage to colocated unit tests. Live checks below are manual rollout tasks.

## Wave 3 follow-up • feature parity and UX

- [ ] Compare the rewrite with Aster at `ee793df`, Jobs and Ohara. Record each missing behavior, restore it or explicitly agree to retire it. Check the production Worker paths as well as the local Go implementations.
- [ ] Check the Clean Reader visually on desktop and mobile in both themes, including onboarding, search, overflow controls, saved items, long headlines, empty states and keyboard navigation. Restore missing reader shortcuts.
- [ ] Check news source selection, RSS output, followed and muted words, read controls, regional filters and private feed labels. Private feeds currently refresh on demand. Restore scheduled refresh with subscriber isolation if required for parity.
- [ ] Compare Bluesky search, thread grouping, link activity, moderation and regional coverage with the original. Check trend suppression during incomplete collection windows.
- [ ] Compare job boards, eligibility, filters, compensation, market reports, skill analysis and CSV exports. Confirm historical comparisons use complete periods.
- [ ] Compare all seven book catalogs, streaming results, deduplication, paging, language and edition handling, rights metadata and reading links.
- [ ] Review briefing quality with varied goals and locations. Tune cross-category trend ordering, reduce repeated stories and distinguish location mentions from local impact. Check that updates preserve reading position and only meaningful changes resurface.
- [ ] Improve Worth knowing verification beyond distinct outlets and headlines. Check independent reporting, primary sources, stale warnings and syndicated copies.
- [ ] Check suggestion quality and visibility. Cover deliberate follows and explicit feedback alongside saves and repeated searches. Keep passive reads out of suggestions and require acceptance.
- [ ] Review snapshot expiry, social deletion requirements and live job availability. Handle guest storage limits and the 8 MiB account document limit. Improve conflict recovery and sync between open devices.
- [ ] Add focused unit tests for uncovered behavior and verify branch CI. Keep the existing specialist tools accessible from the overflow menu.

## Wave 4 • production preparation

- [x] In Full, provision a dedicated Aster Neon PostgreSQL project with independent Terraform state. Set up separate runtime and migration permissions, including temporary catalog tables. Start fresh and leave original data untouched.
- [x] Create the Aster Infisical project with production only. Scope API, collector and migrator identities separately.
- [ ] Renew encrypted service credentials before 31 March 2027 (initial 90-day expiry). Verify unattended authentication after reboot and secret rotation without persistent VPS environment files.
- [x] Configure pooled DATABASE_URL, direct DATABASE_DIRECT_URL, PUBLIC_URL and Google OAuth credentials through Infisical.
- [ ] Add JOOBLE_API_KEY and OPENWEBNINJA_API_KEY when available. Verify the callback at /auth/callback. Keep credentials out of Git, logs and browser bundles.
- [ ] Verify migration recovery and ownership after the initial five migrations. Measure Neon storage, compute, transfer and refresh costs against the free tier before increasing collection frequency.
- [ ] Check real Google login, logout, session expiry, optional guest import, concurrent edits and separation of two accounts. Verify private subscriptions never appear in public discovery.
- [x] Deploy the Go API, scheduler and migration unit from the VPS checkout. Confirm public readiness, demo mode off, OAuth enabled and initial ingestion in all four categories.
- [ ] Investigate partial RSS refreshes, failed swissdevjobs and germantechjobs feeds and empty Gutendex popularity observations. The Gutenberg mirror succeeded. Monitor provider quotas and cleanup.
- [ ] Publish the release workflow and installer, then verify the complete GitHub Actions to GHCR to Full restricted runner path. The initial release was built directly on the VPS.
- [ ] Verify logging, monitoring, backup and restore, reboot and rollback. Check legacy Worker triggers separately before retiring any external resources.
- [ ] Keep Blend automatic deployment paused until its release scripts exclude Paradis and Analysis Chat. Verify only LibreChat and LiteLLM return on rollout.

## Deferred product work

- [ ] Design category-specific controls with the Clean Reader palette after the shared reader is reviewed.
- [ ] After migration, evaluate Blend's existing private LiteLLM chat and embedding endpoints with a scoped Aster key. Keep prompts, grouping, classification, ranking and validation in Aster. Discuss any new Blend endpoint before adding it. Leave LibreChat independent.
- [ ] Restore AI summaries and semantic grouping with isolated embedding versions, privacy safeguards and a deterministic fallback when Blend is unavailable.
- [ ] Evaluate dedicated local sources for flooding, traffic, environmental conditions and public health. Establish coverage, credibility and expiry rules before presenting alerts.
- [ ] Revisit deeper data normalization and cross-category entity relationships once source quality and real usage are understood.
