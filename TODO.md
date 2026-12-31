# Aster remaining work

The unified reader currently runs with sample data. See [the architecture](docs/architecture.md) for implemented behavior and [the README](README.md) for local commands. Keep automated coverage to colocated unit tests. Live checks below are manual rollout tasks.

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

- [ ] In Full, provision a dedicated Aster Neon PostgreSQL project with independent Terraform state. Set up separate runtime and migration permissions, including temporary catalog tables. Start fresh and leave original data untouched.
- [ ] Create the Aster Infisical project with production only. Scope API, collector and migrator identities separately. Verify unattended authentication after reboot and secret rotation without persistent VPS environment files.
- [ ] Configure pooled DATABASE_URL, direct DATABASE_DIRECT_URL, PUBLIC_URL, Google OAuth credentials and required provider settings through Infisical. Register the callback at /auth/callback. Keep credentials out of Git, logs and browser bundles.
- [ ] Run the migrations on the fresh project and verify grants, schema ownership, rerun behavior and recovery. Measure Neon storage, compute, transfer and refresh costs against the free tier before increasing collection frequency.
- [ ] Check real Google login, logout, session expiry, optional guest import, concurrent edits and separation of two accounts. Verify private subscriptions never appear in public discovery.
- [ ] Check live RSS, Bluesky access, job providers and catalog imports. Confirm rate limits, provider quotas, backoff, partial outages, cleanup and cold-start behavior. Disable demo mode for production.
- [ ] Build the Go and React image, API and scheduler services, migration step and release workflow. The current CI runs checks only. Restore deployment through Full's restricted runner, rootless Podman, Caddy and Cloudflare Tunnel. Confirm the active host configuration before cutover.
- [ ] Verify readiness, logging, refresh monitoring, backup and restore, reboot and rollback. Confirm the previous apps can remain available until parity is verified. Retire obsolete Worker triggers only after cutover is approved.

## Deferred product work

- [ ] Design category-specific controls with the Clean Reader palette after the shared reader is reviewed.
- [ ] After migration, evaluate Blend's existing private LiteLLM chat and embedding endpoints with a scoped Aster key. Keep prompts, grouping, classification, ranking and validation in Aster. Discuss any new Blend endpoint before adding it. Leave LibreChat independent.
- [ ] Restore AI summaries and semantic grouping with isolated embedding versions, privacy safeguards and a deterministic fallback when Blend is unavailable.
- [ ] Evaluate dedicated local sources for flooding, traffic, environmental conditions and public health. Establish coverage, credibility and expiry rules before presenting alerts.
- [ ] Revisit deeper data normalization and cross-category entity relationships once source quality and real usage are understood.
