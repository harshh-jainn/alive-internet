// Shared settings shape. Loaded by background (importScripts), popup, and the content script.
self.AliveSettings = (() => {
  const POLITICS_PROMPT = `Hide tweets that are angry, outraged, or picking a fight about politics or society. Hide:
- Rage-bait and complaint threads about cities and civic life: traffic, potholes, infrastructure failures, garbage, local government
- Political fights: dunking on parties, politicians or governments, election mudslinging, "X vs Y" takes
- Crime, violence, police or court news shared to provoke outrage
- Corruption and scam outrage
- Divisive takes on caste, religion, race, language, regionalism, migrants
- Us-vs-them framing, blaming a group, contempt or sarcasm aimed at a community, city or country

Do NOT hide tweets that are warm, curious, funny or appreciative, even when they mention language, culture, religion, a city or a community. For example, keep: "a music show got my friends who grew up speaking another language using words most native speakers don't know". That is a friendly observation, not a fight.

Hide only when the tweet is angry, combative, or written to provoke a reaction.`;

  const AI_PROMPT = `Hide any tweet that is about AI in any way, even in passing. This includes:
- AI models, labs and products: LLMs, GPT, ChatGPT, OpenAI, Claude, Anthropic, Gemini, Grok, Llama, Mistral, DeepSeek, Qwen, Copilot, Cursor, Perplexity, Midjourney, Sora, Hugging Face
- AI building and tooling: agents, agentic, harness, evals, prompts, prompt engineering, context engineering, RAG, fine-tuning, training runs, inference, tokens, benchmarks, MCP, vibe coding, AI coding tools, software factory, autonomous coding
- Local models: running models locally, Ollama, llama.cpp, LM Studio, quantization, GGUF, GPUs and VRAM for running models
- AI industry and debate: AGI, superintelligence, AI safety, alignment, AI jobs and layoffs, AI startups and funding, compute, data centers for AI
- AI-generated content: AI images, video, art, music, demos of what a model can do, "I built this with AI"
- Jokes, memes and hot takes about AI or about people who use it

If the tweet mentions or refers to AI, machine learning, or any of the above, hide it. When unsure, hide it.`;

  const DEFAULTS = { enabled: true, provider: "jev", keys: { jev: "", sarvam: "" }, filters: [], threshold: 0.5, blurPending: true };
  const MODES = ["off", "hide", "show"];
  const MODE_LABEL = { off: "Off", hide: "Hide", show: "Show only" };

  function normalize(raw = {}) {
    const s = { ...DEFAULTS, ...raw, keys: { ...DEFAULTS.keys, ...raw.keys } };
    if (!Array.isArray(s.filters)) s.filters = [];
    // first run: start with AI + Politics
    if (!s.filters.length && !raw.seeded) {
      s.filters = [
        { id: "f1", name: "AI", prompt: AI_PROMPT, mode: "hide" },
        { id: "f2", name: "Politics", prompt: POLITICS_PROMPT, mode: "hide" },
      ];
    }
    // Ads: rule-based (X's own promoted marker), no model call. Added once; deleting it sticks.
    if (!raw.adsSeeded && !s.filters.some((f) => f.kind === "ads")) {
      s.filters.push({ id: "ads", name: "Ads", kind: "ads", prompt: "", mode: "hide" });
      s._upgraded = true;
    }
    s.adsSeeded = true;
    s.seeded = true;
    return s;
  }

  const activeFilters = (s) => s.filters.filter((f) => f.kind !== "ads" && f.mode !== "off" && (f.prompt || "").trim());
  const isActive = (s) => s.enabled && !!s.keys[s.provider] && activeFilters(s).length > 0;
  const adsHide = (s) => s.enabled && s.filters.some((f) => f.kind === "ads" && f.mode === "hide");

  return { DEFAULTS, MODES, MODE_LABEL, POLITICS_PROMPT, normalize, activeFilters, isActive, adsHide };
})();
