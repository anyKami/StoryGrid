import { check, object } from './types.js';
import { requestMain } from './main-request.js';
import { withChatPreset } from './presets.js';

function decode(text, message = '裁判未返回单个合法 JSON 对象') {
  try {
    return JSON.parse(text, (key, value) => {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error();
      return value;
    });
  } catch {
    throw new Error(message);
  }
}

export function parseCustomParams(text = '') {
  const message = '自定义请求参数必须是合法的 JSON 对象';
  check(typeof text === 'string', message);
  if (!text.trim()) return {};
  const params = decode(text, message);
  check(object(params), message);
  for (const key of ['model', 'messages', 'stream', 'temperature', 'max_tokens']) {
    check(!Object.hasOwn(params, key), '自定义请求参数不能覆盖 ' + key);
  }
  return params;
}

// Correct punctuation only outside quoted text. A missing value is never a trailing comma.
function modelSyntax(text) {
  return text.replace(/"(?:\\[\s\S]|[^"\\])*"|[，：,]/g, (token, index) => {
    if (token.startsWith('"')) return token.replace(/[\r\n\t]/g, c => JSON.stringify(c).slice(1, -1));
    if (token === '：') return ':';
    let next = index + 1, prev = index - 1;
    while (next < text.length && /\s/.test(text[next])) next++;
    if (text[next] !== '}' && text[next] !== ']') return ',';
    while (prev >= 0 && /\s/.test(text[prev])) prev--;
    return prev >= 0 && !'[{,，:：'.includes(text[prev]) ? '' : ',';
  });
}

// JSON.parse keeps only the last occurrence. Inspect each object's own keys
// after syntax validation, including escaped spellings such as "\u0069d".
function checkDuplicates(text) {
  const stack = [];
  let previous;
  for (const { 0: token, index } of text.matchAll(/"(?:\\[\s\S]|[^"\\])*"|[{}\[\],:]/g)) {
    const frame = stack.at(-1);
    if (token === '{' || token === '[') stack.push({ values: new Map() });
    else if (token === ':') {
      frame.key = JSON.parse(previous);
      frame.start = index + 1;
    } else if (token === ',' || token === '}' || token === ']') {
      if (frame.key !== undefined) {
        const value = text.slice(frame.start, index).trim();
        const old = frame.values.get(frame.key);
        check(old === undefined || old === value, 'JSON 重复字段值冲突：' + frame.key.slice(0, 80));
        frame.values.set(frame.key, value);
        delete frame.key;
      }
      if (token !== ',') stack.pop();
    }
    previous = token;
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
      try { JSON.parse(modelSyntax(candidate)); } catch { continue; }
    }
    found.push(candidate);
  }
  return found;
}
export function parseJSON(raw) {
  check(typeof raw === 'string' && raw.length <= 1000000, '裁判返回为空或过长');
  check(raw.trim().length > 0, '裁判返回为空（可能触发接口风控或思考额度不足）');
  // Bound the preview by Unicode code points without splitting surrogate pairs.
  const head = raw.match(/^.{0,60}/su)[0];
  const preview = '（返回开头：' + head + (head.length < raw.length ? '…' : '') + '）';
  const multiple = '裁判返回了多个 JSON 对象，请检查预设是否夹带状态栏或多余花括号' + preview;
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
    check(fences.length === 1, multiple);
    const outside = text.slice(0, fence.index) + text.slice(fence.index + fence[0].length);
    check(!containers(outside).length, multiple);
    payload = fence[1].trim();
  }
  // Some gateways serialize the entire object as a string. Unwrap exactly once.
  if ((payload ?? text).startsWith('"') && (payload ?? text).endsWith('"')) {
    const unwrapped = decode(payload ?? text);
    check(typeof unwrapped === 'string', '裁判必须返回 JSON 对象');
    payload = unwrapped.trim();
  }
  const candidates = containers(payload ?? text);
  check(candidates.length > 0, '裁判未返回 JSON 对象' + preview);
  check(candidates.length === 1, multiple);
  // A fenced response must still decode as a whole; don't salvage nested prose.
  payload = modelSyntax(payload ?? candidates[0]);
  const value = decode(payload);
  check(object(value), '裁判必须返回 JSON 对象');
  checkDuplicates(payload);
  return value;
}
export function endpoint(value, resource = 'chat/completions') {
  const url = new URL(value);
  check(
    ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.href.includes('#'),
    '请填写有效的 OpenAI 兼容 API 地址',
  );
  const base = url.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|models)$/, '');
  url.pathname = base + '/' + resource;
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
async function checkResponse(response, label) {
  if (response.ok) return;
  let detail = '';
  try {
    detail = (await response.text()).trim();
  } catch {
    // The status is still useful when the response body is unavailable.
  }
  if (detail) {
    try {
      const message = JSON.parse(detail)?.error?.message;
      if (typeof message === 'string' && message.trim()) detail = message.trim();
    } catch {
      // Non-JSON responses can still provide useful text.
    }
  }
  throw new Error(label + ' HTTP ' + response.status + (detail ? '：' + detail.slice(0, 160) : ''));
}

// Retain a bounded preview only while the parsed response is being validated.
const rawResponses = new WeakMap();
export function responsePreview(answer) {
  return rawResponses.get(answer) ?? JSON.stringify(answer)?.slice(0, 32000);
}
export async function requestJSON(ctx, s, prompt, fetcher = globalThis.fetch, signal) {
  const timeout = Number(s.timeout),
    tokens = Number(s.tokens),
    temperature = Number(s.temperature);
  check(
    Number.isFinite(timeout) &&
      timeout >= 1 &&
      timeout <= 600 &&
      (tokens === 0 || (Number.isInteger(tokens) && tokens >= 32 && tokens <= 131072)) &&
      Number.isFinite(temperature) &&
      temperature >= 0 &&
      temperature <= 2,
    '请检查超时、温度和输出 Token',
  );
  let finishReason;
  async function run(requestSignal) {
    const requestPrompt = withChatPreset(ctx, s, prompt);
    if (s.mode === 'main')
      return requestMain(ctx, requestPrompt, tokens, requestSignal, fetcher);
    if (s.mode === 'profile') {
      check(
        s.profile && ctx.ConnectionManagerRequestService,
        '请选择可用的 Connection Manager Profile',
      );
      const response = await ctx.ConnectionManagerRequestService.sendRequest(
        s.profile,
        requestPrompt,
        tokens || undefined,
        { signal: requestSignal, stream: false, extractData: true },
        { temperature },
      );
      return typeof response === 'string' ? response : response?.content;
    }
    const url = s.url?.trim();
    const key = s.key?.trim();
    const model = s.model?.trim();
    check(s.mode === 'custom' && url && model, '请填写 API 地址和模型名');
    const response = await fetcher(endpoint(url), {
      method: 'POST',
      signal: requestSignal,
      credentials: 'omit',
      headers: {
        'Content-Type': 'application/json',
        ...(key ? { Authorization: 'Bearer ' + key } : {}),
      },
      body: JSON.stringify({
        ...parseCustomParams(s.customParams),
        model,
        temperature,
        ...(tokens > 0 ? { max_tokens: tokens } : {}),
        stream: false,
        messages: [{ role: 'user', content: requestPrompt }],
      }),
    });
    await checkResponse(response, '逻辑接口');
    const choice = (await response.json()).choices?.[0];
    finishReason = choice?.finish_reason;
    return choice?.message?.content;
  }
  const text = await withDeadline(run, timeout * 1000, '逻辑模型请求超时', signal);
  try {
    const answer = parseJSON(text);
    rawResponses.set(answer, text.slice(0, 32000));
    return answer;
  } catch (error) {
    const failure = finishReason === 'length'
      ? new Error('模型输出达到 Token 上限而被截断（finish_reason=length），请检查输出上限或精简上下文', { cause: error })
      : error;
    if (typeof text === 'string') Object.defineProperty(failure, 'rawReply', { value: text.slice(0, 32000) });
    throw failure;
  }
}
export async function listModels(s, signal, fetcher = globalThis.fetch) {
  const url = s.url?.trim();
  const key = s.key?.trim();
  check(url, '请先填写 API 地址');
  const timeout = Number(s.timeout);
  check(Number.isFinite(timeout) && timeout >= 1 && timeout <= 600, '请检查超时设置');
  const modelsUrl = endpoint(url, 'models');
  return withDeadline(async (requestSignal) => {
    const response = await fetcher(modelsUrl, {
      method: 'GET',
      signal: requestSignal,
      credentials: 'omit',
      headers: key ? { Authorization: 'Bearer ' + key } : {},
    });
    await checkResponse(response, '读取模型列表失败');
    const { data } = (await response.json()) ?? {};
    check(Array.isArray(data), '模型列表格式无效');
    const ids = data.map((model) => model?.id).filter((id) => typeof id === 'string' && id.trim());
    check(ids.length > 0, '接口没有返回可选模型');
    return [...new Set(ids)].sort();
  }, timeout * 1000, '读取模型列表超时', signal);
}
export async function testConnection(ctx, s, signal) {
  const value = await requestJSON(ctx, { ...s, chatPreset: '' }, '只返回 JSON 对象 {"ok":true}。', undefined, signal);
  check(value.ok === true, '测试返回格式无效');
}
