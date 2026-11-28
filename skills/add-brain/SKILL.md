---
name: add-brain
description: Wire the "Give it a brain" bring-your-own AI key + model service into a Next.js app. Triggers: add brain, give it a brain, BYO key, bring your own AI key, brain template, AI key panel
---

# add-brain

Adds optional AI to an app without the app paying for it or storing anyone's
key. Template: `templates/brain/` (see its README).
## UX rules (non-negotiable)
1. **The key stays in the browser** and is sent only with the single request that uses it.
2. **Never stored or logged server-side.** No DB field, no log line, no Sentry breadcrumb containing `brain.key`.
3. **Provider errors are never echoed back.** Catch, log a status code at most, return the fallback.
4. **Always a non-AI fallback.** The feature must work with no brain and no server key.
5. **Badge every output**: `<BrainBadge source="ai" | "built-in" />` next to anything a brain may have produced.

## Steps
1. Install (Docker only, never on the host): `docker compose exec app npm i @anthropic-ai/sdk lucide-react` (skip what exists).
2. Copy the template: `./AI/scripts/rollout_brain.sh <repo> --apply` (or copy `templates/brain/{app,components,tests}` by hand). New blueprint apps already have it.
3. Server: in the AI-assisted route, `const brain = parseBrain(body.brain)` (null if absent or unsafe), then
   ```ts
   let text: string | null = null, source: "ai" | "built-in" = "built-in";
   try { text = await brainComplete(brain, prompt, { maxTokens: 800, fallbackModel: "claude-haiku-5-5", signal: AbortSignal.timeout(20_000) }); if (text) source = "ai"; } catch { /* never echo */ }
   return NextResponse.json({ result: text ?? builtInFallback(input), source });
   ```
   `GET /api/brain` → `NextResponse.json({ brain: serverHasBrain() })`.
4. Client: `<BrainButton serverBrain={serverHasKey} />` in the toolbar; `const brain = useBrain()` and send `{ ...payload, brain }` only to AI endpoints; show `<BrainNudge onAdd=… />` where a brain would help; `<BrainBadge source={res.source} />` on results.
5. Rename the `STORE`/`EVT` keys in `brain-panel.tsx` per app if apps share an origin.
6. Merge `templates/brain/openapi-snippet.json` into `app/api/openapi.json/route.ts` (rule 7: undocumented endpoints are incomplete).
7. Verify: `docker compose exec app npx vitest run tests/unit/brain-types.test.ts`, then local-ci. Browser-check the panel at 390px (Playwright).
