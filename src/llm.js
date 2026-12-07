import { check, fields, object } from './types.js';

function decode(text) {
  try {
    return JSON.parse(text, (key, value) => {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error();
      return value;
    });
  } catch {
    throw new Error('裁判未返回单个合法 JSON 对象');
  }
}

// Consume the outer container as a whole. Never salvage an object nested
// inside an invalid array or discard a second payload.
function containers(text) {
  const found = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '{' && text[i] !== '[') continue;
    const start = i;
    let depth = 1,
      quoted = false;
    while (++i < text.length && depth) {
      const ch = text[i];
      if (quoted) {
        if (ch === '\\') i++;
        else if (ch === '"') quoted = false;
      } else if (ch === '"') quoted = true;
      else if (ch === '{' || ch === '[') depth++;
      else if (ch === '}' || ch === ']') depth--;
      if (!depth) break;
    }
    check(!depth, 'JSON 括号不完整');
    const candidate = text.slice(start, i + 1);
    // Ignore numerical footnotes and Markdown labels in surrounding prose.
    if (/^\[\s*\d+\s*\]$/.test(candidate)) continue;
    if (candidate[0] === '[') {
      try { JSON.parse(candidate); } catch { continue; }
    }
    found.push(candidate);
  }
  return found;
}
export function parseJSON(raw) {
  check(typeof raw === 'string' && raw.length <= 1000000, '裁判返回为空或过长');
  // Preserve literal tags inside JSON string values.
  const text = raw
    .replace(/"(?:\\[\s\S]|[^"\\])*"|<(think|thinking)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, (match, tag) =>
      tag ? '' : match,
    )
    .trim();
  const fences = [...text.matchAll(/```(?:json)?[ \t]*\r?\n([\s\S]*?)^[ \t]*```/gim)];
  let payload;
  if (fences.length) {
    const [fence] = fences;
    check(fences.length === 1, '裁判返回了多个 JSON 代码块');
    const outside = text.slice(0, fence.index) + text.slice(fence.index + fence[0].length);
    check(!containers(outside).length, '裁判返回了多个 JSON 对象');
    payload = fence[1].trim();
  } else {
    const candidates = containers(text);
    check(candidates.length === 1, '裁判必须返回单个 JSON 对象');
    payload = candidates[0];
  }
  const value = decode(payload);
  check(object(value), '裁判必须返回 JSON 对象');
  return value;
}
export function endpoint(value) {
  const url = new URL(value);
  check(
    ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash,
    '请填写有效的 OpenAI 兼容 API 地址',
  );
  url.pathname = url.pathname.replace(/\/+$/, '');
  if (!url.pathname.endsWith('/chat/completions'))
    url.pathname = url.pathname.replace(/\/+$/, '') + '/chat/completions';
  return url.href;
}
export async function withDeadline(work, ms, message, signal) {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error(message)), ms);
  const interrupted = new Promise((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason), {
      once: true,
    });
  });
  try {
    return await Promise.race([interrupted, work(controller.signal)]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
export async function requestJSON(ctx, s, prompt, fetcher = globalThis.fetch, signal) {
  const timeout = Number(s.timeout),
    tokens = Number(s.tokens),
    temperature = Number(s.temperature);
  check(
    Number.isFinite(timeout) &&
      timeout >= 1 &&
      timeout <= 600 &&
      Number.isInteger(tokens) &&
      tokens >= 32 &&
      tokens <= 131072 &&
      Number.isFinite(temperature) &&
      temperature >= 0 &&
      temperature <= 2,
    '请检查超时、温度和输出 Token',
  );
  async function run(requestSignal) {
    if (s.mode === 'main')
      return ctx.generateRaw({ prompt, responseLength: tokens, trimNames: false });
    if (s.mode === 'profile') {
      check(
        s.profile && ctx.ConnectionManagerRequestService,
        '请选择可用的 Connection Manager Profile',
      );
      const response = await ctx.ConnectionManagerRequestService.sendRequest(
        s.profile,
        prompt,
        tokens,
        { signal: requestSignal, stream: false, extractData: true },
        { temperature },
      );
      return typeof response === 'string' ? response : response?.content;
    }
    check(s.mode === 'custom' && s.url && s.model, '请填写 API 地址和模型名');
    const response = await fetcher(endpoint(s.url), {
      method: 'POST',
      signal: requestSignal,
      credentials: 'omit',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        ...(s.key ? { Authorization: 'Bearer ' + s.key } : {}),
      },
      body: JSON.stringify({
        model: s.model,
        temperature,
        max_tokens: tokens,
        stream: false,
        messages: [{ role: 'user', content: prompt }],
      }),
    });
    check(response.ok, '逻辑接口 HTTP ' + response.status);
    return (await response.json()).choices?.[0]?.message?.content;
  }
  return parseJSON(await withDeadline(run, timeout * 1000, '逻辑模型请求超时', signal));
}
export async function testConnection(ctx, s, signal) {
  const value = await requestJSON(ctx, s, '只返回 JSON 对象 {"ok":true}。', undefined, signal);
  fields(value, ['ok']);
  check(value.ok === true, '测试返回格式无效');
}
