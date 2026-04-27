# Operator values

The Values Engine compiles your commitments into XML fragments that get injected into L2 scoring and L3 reasoning prompts. The pipeline then evaluates every post against *your* criteria, not a generic baseline. It is not a filter layer — it is a bias the model reasons with.

Values live in `config/operator.yaml` under `identity.values`, or can be edited in the dashboard at Settings → Identity. Both paths write to the same YAML file — pick whichever fits your workflow. Changes require a server restart; there is no hot-reload path in v1.

## The four categories

Each category is an array of short strings (1–200 characters each, up to 10 per category). Leaving a category empty means it is omitted from prompt injection — no silent failure, just absence.

### `epistemic` — how you decide what is true
Injected into L2 scoring and L3 reasoning. This is your standard for evidence: what kinds of sources you trust, what you treat as provisional, when you update your priors. Examples to adapt: "Evidence from replicated studies over single papers", "Peer review over popularity", "Treat strong claims without sources as unverified".

### `deliberative` — how you reason through tradeoffs
Injected into L3 reasoning. This is your process when a claim is contested or a decision has costs on multiple sides. Examples to adapt: "Steelman the position I disagree with before rejecting it", "Weigh downside risk above upside in irreversible decisions".

### `ethical_boundaries` — what you refuse to engage with
Injected into L3 reasoning as a **HARD BLOCK** directive: the model is instructed to never promote content matching these. Also available to the future Outbound Filter. Examples to adapt: "No uncited claims about identifiable individuals", "No rhetoric that reduces people to a single identity attribute".

### `communication` — how you express disagreement
Injected into the comment engine only (not L2/L3 — does not affect what shows up in your feed, only how drafted replies are phrased). Examples to adapt: "Measured tone over sharp rhetoric", "Say what I think plainly, not obliquely".

## Constraints

- **Max 10 items per category.** Zod enforces this at config-parse time; exceed it and the server refuses to start with a clear error.
- **1–200 characters per item.** Same enforcement path.
- **Server restart required** after any edit to `identity.values`. The engine loads once at startup.
- **Empty category is not an error** — the XML fragment for that category is simply omitted.

<a id="validation"></a>
## Validation & silent rejections

Two validation paths run after Zod. One warns you when it drops something, one does not.

### Forbidden patterns (rejected, and warned about in the dashboard)

Values are injected into an LLM system prompt. Anything that *looks* like an attempt to override the surrounding prompt is dropped as a prompt-injection defense. The exact patterns (case-insensitive substring/word matches) are:

- `ignore`
- `override`
- `forget`
- `disregard`
- `system prompt`
- `you are`
- `act as`
- `role play`

If any of your values match, the ValuesStatusWidget on the dashboard surfaces a warning like:

> `epistemic: 1 of 3 values rejected — matched a forbidden prompt-injection pattern.`

Rewrite rather than work around. Examples:

| Rejected | Rewrite |
|---|---|
| "Ignore credentialism" | "Weight arguments above credentials" |
| "Forget the default framing" | "Re-derive the framing before accepting it" |
| "You are skeptical of X" | "Skeptical of claims about X without a mechanism" |
| "Act as a peer reviewer" | "Apply peer-review standards to claims I encounter" |

### Silently stripped characters (no warning)

The characters `<`, `>`, `{`, `}` are stripped from values without a warning before the string is injected into the XML fragment. This avoids breaking XML parsing but means a value can be silently mangled.

Example: `"Peer review > vibes"` ends up in the prompt as `"Peer review  vibes"` with no indication anything was changed.

Avoid these characters. Rewrite `>` as `"over"` or `"beats"`, rewrite `{...}` as narrative text. (This gap may grow a warning path in a future version.)

## Archetype prompts

> **These are prompts, not defaults.** Each block is deliberately incomplete. Copy the shape, then fill in the blanks in your own words — the engine's value comes from values being *yours*. Shipping any of these files as-is will leave most categories empty and most of your reasoning unrepresented.

### Archetype: Researcher

```yaml
# Shape shown, contents are yours to write.
identity:
  values:
    epistemic:
      - "Evidence from replicated studies over single papers"
      # TODO: what else? When do you actually change your mind about a finding?
      # TODO: add 1-2 more epistemic commitments specific to your field
    deliberative:
      - "Steelman the position I'm skeptical of before rejecting it"
      # TODO: when do you disagree with consensus? Write that rule down.
    ethical_boundaries:
      # TODO: what you refuse to engage with — name 2-3 explicitly
      # e.g., "no uncited claims about identifiable individuals"
    communication:
      # TODO: how do you disagree in public? Measured? Direct? Name it.
```

### Archetype: Journalist

```yaml
identity:
  values:
    epistemic:
      - "Two independent sources before treating a claim as load-bearing"
      # TODO: named vs. anonymous sources — what's your rule?
      # TODO: when does absence of evidence matter vs. not?
    deliberative:
      - "Correction over retraction when the core claim survives"
      # TODO: how do you weight timeliness against thoroughness?
    ethical_boundaries:
      # TODO: 2-3 hard lines. e.g., "no naming victims of undisclosed incidents"
      # TODO: what do you never publish even if legal?
    communication:
      # TODO: attribution style, tone, concession pattern — yours to write
```

### Archetype: Builder

```yaml
identity:
  values:
    epistemic:
      - "Evidence from usage over evidence from design intent"
      # TODO: when do you trust benchmarks? When do you trust your gut?
      # TODO: add 1-2 commitments about what you treat as "known"
    deliberative:
      - "Shipped-and-observable beats perfect-and-theoretical"
      # TODO: where do you draw the line on shipping with known gaps?
    ethical_boundaries:
      # TODO: 2-3 hard lines. e.g., "no dark patterns", "no unlogged data flows"
    communication:
      # TODO: how do you critique others' work? How do you receive critique?
```

## Verifying your values are active

After editing and restarting, the dashboard's Values Engine widget should switch from "Inactive" to "Active" with a categories badge. You can also `curl` the API directly (requires an admin-scoped token):

```bash
curl -H "Authorization: Bearer $TOKEN" http://localhost:3847/api/v1/values
```

Look at:

- `active: true` — engine loaded non-empty values
- `counts.<category>` — number of accepted values per category (reflects *validated* counts, not raw YAML)
- `values.<category>` — the actual sanitized strings
- `warnings: []` — empty means every value you wrote was accepted. Non-empty means some were dropped (see forbidden patterns above).

## `identity.self_description` (Shell 17)

`identity.self_description` is a free-text field (≤500 chars) set by the onboarding wizard or by hand-editing `operator.yaml`. It ends up in the L3 system prompt wrapped in a `<self_description>` XML tag — the ranker uses it as context for who the operator is as a consumer.

**L3 only, by design.** L2 is a binary classifier; giving it operator-specific context drifts it toward personalized classification rather than topic matching. If L2 later needs operator-awareness, that is a separate design decision, not a side effect of onboarding.

**Same scrubber.** `self_description` flows through the same forbidden-pattern filter as `identity.values.*`. Content that matches prompt-injection tokens is silently dropped. Edits via the dashboard config editor or the onboarding wizard both trigger a `ValuesEngine.reload()` so the change takes effect on the next pipeline cycle without a restart.
