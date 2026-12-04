// The one place that decides which model answers. The Overview, the status bar, the live provider and the diagnostics all read it, so they cannot
// disagree about the default when a role is not set.
/** Default model IDs are what Groq lists today (the Llama 3.x IDs were shut down 16 Aug 2026). UNVERIFIED against your account: run `npm run models` to list what your key can use. */
export const DEFAULT_MODELS = { fast: "openai/gpt-oss-20b", strong: "openai/gpt-oss-120b" };

export type ModelEnv = {
  PROVIDER_MODE?: string;
  LLM_MODEL?: string;
  LLM_MODEL_TRIAGE?: string;
  LLM_MODEL_FAST?: string;
  LLM_MODEL_DRAFT?: string;
  LLM_MODEL_CHECK?: string;
};

export function effectiveModels(env: ModelEnv): { triage: string; draft: string; check: string } {
  return {
    triage: env.LLM_MODEL_TRIAGE ?? env.LLM_MODEL_FAST ?? DEFAULT_MODELS.fast,
    draft: env.LLM_MODEL_DRAFT ?? env.LLM_MODEL ?? DEFAULT_MODELS.strong,
    check: env.LLM_MODEL_CHECK ?? env.LLM_MODEL_FAST ?? DEFAULT_MODELS.fast,
  };
}

/** What a person is told is answering: the draft model's ID when live, otherwise what the mode really is. */
export function effectiveModelName(env: ModelEnv): string {
  if (env.PROVIDER_MODE === "live") return effectiveModels(env).draft;
  if (env.PROVIDER_MODE === "replay") return "Recorded responses";
  return "Scripted test replies, not a real model";
}
