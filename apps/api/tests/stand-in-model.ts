import { offlineR1, offlineR3, type R3Input } from "@assay/llm";

import { AGENT_PROMPTS } from "../src/agent/prompts.js";
import { RecordingProvider } from "../src/agent/record.js";
import { GeminiProvider, type GeminiTransport } from "../src/explain/gemini.js";

/**
 * Stand-in models for tests: the real `GeminiProvider` and the real prompts
 * over a fake `generateContent`, so no test reaches the network.
 */

export const MODEL = "gemini-test";
export const R1_PREFIX = "Narration (JSON string): ";
export const R3_PREFIX = "Case (JSON):\n";

export type Answer = (user: string) => unknown;

export /** A model that does the job: the regex reading for R1, the frozen order for R3. */
const faithful: Answer = (user) =>
  user.startsWith(R1_PREFIX)
    ? offlineR1({ role: "R1", obs_id: "o", narration: JSON.parse(user.slice(R1_PREFIX.length)) as string })
    : offlineR3({ role: "R3", ...(JSON.parse(user.slice(R3_PREFIX.length)) as Omit<R3Input, "role">) });

/**
 * A model that reads split and glued references: every span that starts and
 * ends on a letter or digit and holds a UTR's sixteen of them. Over-producing
 * is safe by design, so this is the reader the messy datasets call for.
 */
export const spans: Answer = (user) => {
  if (!user.startsWith(R1_PREFIX)) return faithful(user);
  const narration = JSON.parse(user.slice(R1_PREFIX.length)) as string;
  const found = new Set<string>();
  for (let i = 0; i < narration.length; i += 1) {
    for (let j = i + 1; j <= narration.length; j += 1) {
      const span = narration.slice(i, j);
      if (/^[A-Za-z0-9](.*[A-Za-z0-9])?$/.test(span) && span.replace(/[^A-Za-z0-9]/g, "").length === 16) {
        found.add(span);
      }
    }
  }
  return { utr_candidates: [...found], counterparty_hint: null, reference_hints: [] };
};

function gemini(answer: Answer, sent: string[] = []): GeminiProvider {
  const client: GeminiTransport = {
    generateContent: ((params: { contents: string }) => {
      sent.push(params.contents);
      return Promise.resolve({ text: JSON.stringify(answer(params.contents)) });
    }) as never,
  };
  return new GeminiProvider({
    apiKey: "unused",
    modelId: MODEL,
    prompts: AGENT_PROMPTS,
    maxTokens: 512,
    timeoutMs: 1000,
    client,
  });
}

export function recorder(answer: Answer, cache = new Map<string, unknown>(), sent: string[] = []) {
  return new RecordingProvider(gemini(answer, sent), {
    cache,
    keep: () => undefined,
    minIntervalMs: 0,
    sleep: () => Promise.resolve(),
  });
}
