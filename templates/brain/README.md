# Brain template ("Give it a brain")

Bring-your-own AI key + model as a standard service for every app. Reference
implementation: an operator app (see the add-brain skill).

| File | Role |
|------|------|
| `app/lib/brain/types.ts` | `Brain`, `BRAIN_PRESETS`, `parseBrain` (the SSRF guard) |
| `app/lib/brain/complete.ts` | `brainComplete()` (Anthropic or OpenAI-compatible), `serverHasBrain()` |
| `components/brain/brain-panel.tsx` | `useBrain`, `BrainPanel`, `BrainNudge`, `BrainButton`, `BrainBadge` (Tailwind + shadcn tokens) |
| `tests/unit/brain-types.test.ts` | `parseBrain` SSRF + shape tests |
| `openapi-snippet.json` | `Brain` schema + `GET /brain` for the app's OpenAPI spec |

Everything except this README and the snippet is copied verbatim into the app
(paths are relative to the app root; alias `@/` = app root). New apps from the
blueprint get it automatically (`scripts/init_blueprint.sh`). Existing apps:
`scripts/rollout_brain.sh <repo…>`. Wiring steps and UX rules: the `add-brain` skill
(`.claude/skills/add-brain/SKILL.md`).

Needs `@anthropic-ai/sdk`, `lucide-react`, `@/app/lib/utils` (`cn`) in the app.
