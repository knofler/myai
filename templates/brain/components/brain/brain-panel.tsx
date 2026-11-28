"use client";

import { useId, useState, useSyncExternalStore } from "react";
import { Brain as BrainIcon, Check, Trash2 } from "lucide-react";
import { BRAIN_PRESETS, type Brain } from "@/app/lib/brain/types";
import { cn } from "@/app/lib/utils";

/** localStorage key. Rename per app if several apps share an origin. */
const STORE = "app.brain";
const EVT = "app-brain";
/** In-memory copy, so a brain still works for this session when storage is blocked. */
let current: Brain | null | undefined;

/** The brain lives in this browser only. Storage can throw (private mode): treat as none. */
export function loadBrain(): Brain | null {
  if (current !== undefined) return current;
  try {
    const v = JSON.parse(localStorage.getItem(STORE) ?? "null") as Brain | null;
    current = v && v.key && v.model ? v : null;
  } catch {
    current = null;
  }
  return current;
}
function saveBrain(b: Brain | null) {
  current = b;
  try {
    if (b) localStorage.setItem(STORE, JSON.stringify(b));
    else localStorage.removeItem(STORE);
  } catch {
    /* not persisted; still used for this session */
  }
  window.dispatchEvent(new Event(EVT));
}
function subscribe(cb: () => void) {
  window.addEventListener(EVT, cb);
  return () => window.removeEventListener(EVT, cb);
}
/** The current brain, shared by every component on the page. Send it in the request body as `brain`. */
export function useBrain(): Brain | null {
  return useSyncExternalStore(subscribe, loadBrain, () => null);
}

/** Short label like "Claude · claude-haiku-5-5". */
export function brainLabel(b: Brain): string {
  const p = BRAIN_PRESETS.find((x) => x.provider === b.provider && (x.provider === "anthropic" || x.baseUrl === b.baseUrl));
  return `${p?.label.split(" (")[0] ?? new URL(b.baseUrl ?? "https://x").hostname} · ${b.model}`;
}

/** "AI vs built-in" badge: every output that may come from a brain must carry one. */
export function BrainBadge({ source, className }: { source: "ai" | "built-in"; className?: string }) {
  return (
    <span
      data-testid="brain-badge"
      data-source={source}
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium",
        source === "ai" ? "border-primary bg-primary text-primary-foreground" : "border-border bg-muted text-muted-foreground",
        className,
      )}
    >
      {source === "ai" && <BrainIcon aria-hidden className="size-3" />}
      {source === "ai" ? "AI" : "Built-in"}
    </span>
  );
}

const FIELD =
  "rounded-lg border border-border bg-background px-3 py-2 text-base text-foreground placeholder:text-muted-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary";

interface Props {
  brain: Brain | null;
  onChange?: (b: Brain | null) => void;
  onDone: () => void;
}

/** Pick a provider, paste a key, choose a model. Stored in this browser, sent only with a request that uses it. */
export function BrainPanel({ brain, onChange, onDone }: Props) {
  const initial = BRAIN_PRESETS.find((p) => brain && p.provider === brain.provider && (p.provider === "anthropic" || p.baseUrl === brain.baseUrl)) ?? (brain ? BRAIN_PRESETS.at(-1)! : BRAIN_PRESETS[0]!);
  const [presetId, setPresetId] = useState(initial.id);
  const preset = BRAIN_PRESETS.find((p) => p.id === presetId)!;
  const [key, setKey] = useState(brain?.key ?? "");
  const [model, setModel] = useState(brain?.model ?? initial.models[0] ?? "");
  const [baseUrl, setBaseUrl] = useState(brain?.baseUrl ?? initial.baseUrl ?? "");
  const ids = { key: useId(), model: useId(), url: useId(), list: useId() };

  const ok = key.trim() && model.trim() && (preset.provider === "anthropic" || /^https:\/\//.test(baseUrl.trim()));
  const save = () => {
    if (!ok) return;
    const b: Brain = { provider: preset.provider, key: key.trim(), model: model.trim(), ...(preset.provider === "openai" ? { baseUrl: baseUrl.trim() } : {}) };
    saveBrain(b);
    onChange?.(b);
    onDone();
  };

  return (
    <div data-testid="brain-panel" className="flex flex-col gap-3 rounded-xl border border-border bg-muted p-3">
      <div className="flex flex-wrap gap-2" role="group" aria-label="AI provider">
        {BRAIN_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            aria-pressed={presetId === p.id}
            onClick={() => {
              setPresetId(p.id);
              setModel(p.models[0] ?? "");
              if (p.id !== "custom") setBaseUrl(p.baseUrl ?? "");
            }}
            className={cn(
              "rounded-full border px-3 py-1 text-sm font-semibold transition-colors",
              presetId === p.id ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-foreground hover:bg-muted",
            )}
          >
            {p.label}
          </button>
        ))}
      </div>
      {preset.id === "custom" && (
        <input id={ids.url} aria-label="Base URL" className={FIELD} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.example.com/v1" />
      )}
      <div className="grid gap-2 sm:grid-cols-2">
        <input
          id={ids.key}
          data-testid="brain-key"
          aria-label="API key"
          type="password"
          autoComplete="off"
          className={FIELD}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder={preset.keyHint}
        />
        <input
          id={ids.model}
          data-testid="brain-model"
          aria-label="Model"
          list={ids.list}
          className={FIELD}
          value={model}
          onChange={(e) => setModel(e.target.value)}
          placeholder="model id"
        />
        <datalist id={ids.list}>
          {preset.models.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      </div>
      <p className="text-xs text-muted-foreground">Your key stays in this browser. It is sent only with a request that uses it, used once, and never stored on our server.</p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          data-testid="brain-save"
          disabled={!ok}
          onClick={save}
          className="flex items-center gap-2 rounded-full bg-primary px-4 py-1.5 font-semibold text-primary-foreground disabled:opacity-50"
        >
          <Check aria-hidden className="size-4" /> Plug in brain
        </button>
        {brain && (
          <button
            type="button"
            onClick={() => {
              saveBrain(null);
              onChange?.(null);
              onDone();
            }}
            className="flex items-center gap-2 rounded-full border border-border px-4 py-1.5 text-sm text-foreground hover:bg-muted"
          >
            <Trash2 aria-hidden className="size-4" /> Remove
          </button>
        )}
        <button type="button" onClick={onDone} className="rounded-full px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground">
          Cancel
        </button>
      </div>
    </div>
  );
}

/** The nudge: show where the app would do better with a brain (e.g. the user typed their own context). */
export function BrainNudge({ onAdd, children }: { onAdd: () => void; children?: React.ReactNode }) {
  return (
    <button
      type="button"
      data-testid="brain-nudge"
      onClick={onAdd}
      className="flex items-start gap-3 rounded-xl border-2 border-dashed border-border bg-muted p-3 text-left transition-colors hover:bg-background"
    >
      <BrainIcon aria-hidden className="mt-0.5 size-6 shrink-0 text-primary" />
      <span>
        <span className="block font-bold text-foreground">Give it a brain</span>
        <span className="block text-sm text-muted-foreground">
          {children ?? "Plug in any AI key (Claude, OpenAI, OpenRouter, Groq…) for AI-written results. Without one, the app uses its built-in fallback."}
        </span>
      </span>
    </button>
  );
}

/** The headline control: "Give it a brain". Pulses until a brain is plugged in, then shows which one. */
export function BrainButton({ serverBrain = false, className }: { serverBrain?: boolean; className?: string }) {
  const brain = useBrain();
  const [open, setOpen] = useState(false);
  const on = !!brain || serverBrain;
  return (
    <div className={cn("relative", className)}>
      <button
        type="button"
        data-testid="brain-button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={cn(
          "flex items-center gap-2 rounded-full px-4 py-2 text-base font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
          on ? "border border-border bg-muted text-foreground hover:bg-background" : "animate-pulse bg-primary text-primary-foreground hover:animate-none",
        )}
      >
        <BrainIcon aria-hidden className="size-5" />
        {brain ? <span className="max-w-[14rem] truncate">Brain: {brain.model}</span> : serverBrain ? "Brain on" : "Give it a brain"}
      </button>
      {open && (
        <div
          className="absolute left-0 top-full z-30 mt-2 w-[min(36rem,calc(100vw-2rem))] rounded-2xl border border-border bg-card p-4 text-card-foreground shadow-2xl"
          onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
        >
          <p className="mb-1 text-lg font-bold">Give it a brain</p>
          <p className="mb-3 text-sm text-muted-foreground">
            Bring a key from Claude, OpenAI, OpenRouter, Groq, DeepSeek or any OpenAI-compatible service. It stays in this browser.
          </p>
          <BrainPanel brain={brain} onDone={() => setOpen(false)} />
        </div>
      )}
    </div>
  );
}
