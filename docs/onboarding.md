# Onboarding wizard (Shell 17)

The onboarding wizard is the one-shot generator that takes a fresh OpenAlter
install to a working L1/L2/L3 profile. Think `npm init` for operators: a
6-step form, 30–60 seconds, and you're reading your feed.

Once applied, the wizard is **never an editor**. The YAML files it writes
(`operator.yaml`, `filters.yaml`) are the source of truth — further edits
happen through the Settings and Filters pages, or by hand-editing YAML and
restarting.

## Flow

The dashboard redirects `/` and `/feed` to `/onboarding` when
`operator.yaml` has no `onboarding.completed_at`. Direct navigation to
`/onboarding` is always allowed, so you can re-enter the wizard after a
reset.

### Steps

1. **Archetype** — pick a bundled profile. Each seeds a different set of
   topics, muted keywords, anti-preferences, preferred sources, and tone.
   The `blank` archetype starts empty.
2. **Identity** — optional display name plus a free-text self-description
   (≤500 chars) that feeds the L3 ranker's prompt. PII is detected and
   surfaced as a warning; content matching the prompt-injection forbidden
   patterns is silently scrubbed.
3. **Topics** — the L3 interests seeded by the archetype. Adjust weights,
   drop any that don't fit. Add more later in the Filters page.
4. **Filters** — L1 muted keywords, L2 filter-out categories, and tone.
5. **Sources** — preferred accounts or lists to boost in L3.
6. **Review** — the final `ResolvedProfile` JSON, Apply button.

## HTTP surface

All endpoints require the admin-scoped bearer token.

| Method | Path | Purpose |
|---|---|---|
| GET  | `/api/v1/onboarding/archetypes`             | List bundled archetypes |
| POST | `/api/v1/onboarding/apply`                  | Apply a ResolvedProfile |
| POST | `/api/v1/onboarding/reset`                  | Clear completion flag (flag-only reset) |
| POST | `/api/v1/onboarding/reset?wipe_seeds=true`  | Flag-reset + surgical wipe of tagged entries |

`POST /apply` is serialised by a process-level lock — concurrent calls get
one 200 and one 409. The wizard UI does not expose this, but scripts
hitting the API should retry on 409.

## Re-onboarding

There are two reset modes:

- **Flag-only (`/reset`):** clears `onboarding.completed_at` and
  `archetype_id` in `operator.yaml`. `filters.yaml`, `source_priorities`,
  and the `onboarding_seeds` table are untouched. Useful if you want to
  walk the wizard again without losing seed rows.
- **Wipe (`/reset?wipe_seeds=true`):** does the above, plus deletes every
  row the applier tagged in `onboarding_seeds` — muted keywords, filter-out
  categories, interest keys, source priorities. **Manual edits are
  preserved**, because only tagged rows are removed.

Re-applying the same archetype is idempotent. Re-applying a *different*
archetype leaves the previous archetype's tagged seeds in place unless you
run a wipe first.

## Backups

Every `configManager.update()` call writes a timestamped backup to
`config/operator.yaml.backup-*` / `filters.yaml.backup-*`. The applier
performs up to three updates per run, so a single apply produces three
backup entries per file. `ConfigManager` keeps the 20 most recent per file
and prunes older ones — see `src/config/manager.ts`.

If the applier's Step 2 fails, Step 1 is rolled back automatically via
`configManager.rollback(file, timestamp)`. If Step 3 fails, both Step 1
and Step 2 are rolled back. If Step 4 (setting the completion flag) fails,
the state is "seeded but flag unset"; re-applying the same profile will
heal it because the merge helpers are idempotent.

## Adding a new archetype

Archetypes live in `src/onboarding/archetypes/*.yaml` and are loaded at
process startup. Each file is a single YAML document matching
`ArchetypeSchema` (see `src/onboarding/schema.ts`). Open a PR with the new
file — CI validates the bundle, and the loader fails fast on duplicate
ids or corrupt YAML.

Required fields: `id` (kebab-case, unique), `display_name`, `icon` (emoji
or short string), `description`, `persona` (≤500 chars). Optional fields
include `topics`, `anti_preferences`, `preferred_sources`,
`blocked_patterns`, `tone`.

## Audit events

| Action | Metadata |
|---|---|
| `onboarding.started`   | `{ archetype_id }` |
| `onboarding.completed` | `{ archetype_id, seeded_counts, pii_warnings_count, values_validator_rejections, operator_backup_ts, filters_backup_ts }` |
| `onboarding.reset`     | `{ prev_archetype_id, wipe_seeds, wiped_counts? }` |

## Manual QA checklist

Before shipping a change to the wizard:

- [ ] Fresh install (`operator.yaml` without `onboarding:`) → `/feed`
      redirects to `/onboarding`.
- [ ] Archetype selection → Step 2 shows seeded persona.
- [ ] Refresh mid-wizard → state rehydrates from sessionStorage.
- [ ] Apply succeeds, success screen shows seeded counts.
- [ ] PII in self-description (e.g. `my email is a@b.com`) → warning shown.
- [ ] Prompt-injection payload in self-description → apply still succeeds
      but compiled L3 fragment (check `src/values/engine.ts` output)
      does **not** contain the raw payload.
- [ ] `/reset` → dashboard redirects back to `/onboarding`.
- [ ] `/reset?wipe_seeds=true` → manually added filter entries survive;
      tagged ones are gone.
- [ ] Running the wizard twice with the same archetype produces no
      duplicate rows in `filters.yaml` or `onboarding_seeds`.

## Trust boundary notes

The self-description is user-authored text that ends up inside the L3
system prompt via XML-wrapped concatenation. The values validator applies
the same forbidden-pattern scrubber it uses for `identity.values.*`. The
PII scrubber runs in detect-only mode — it surfaces warnings but does not
block. Operators who see a PII warning should decide case-by-case whether
to edit or proceed.
