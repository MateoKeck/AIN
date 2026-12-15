// One small, rate-limited doorway to Claude. Everything it writes is checked by the caller,
// and every call's token usage is metered (see meter.js).
import { meter } from './meter.js';

const MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';
const CONCURRENCY = 4;
const TIMEOUT_MS = 20000;

export const llmEnabled = () => !!process.env.ANTHROPIC_API_KEY;

export function limiter(max) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= max || !queue.length) return;
    active++;
    const { fn, resolve, reject } = queue.shift();
    fn().then(resolve, reject).finally(() => { active--; next(); });
  };
  return (fn) => new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); next(); });
}
const limit = limiter(CONCURRENCY);

/** purpose: 'story' | 'narration' (shared newsroom work) or 'personal' (for one reader). */
export function claudeText(prompt, { maxTokens = 400, purpose = 'other' } = {}) {
  return limit(async () => {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: MODEL, max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }] }),
    });
    if (!res.ok) throw new Error('Claude API ' + res.status);
    const data = await res.json();
    meter.llm({ purpose, inputTokens: data.usage?.input_tokens || 0, outputTokens: data.usage?.output_tokens || 0 });
    return data.content?.map((b) => b.text || '').join('') || '';
  });
}
