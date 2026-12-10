export function resolveHostModule(path) {
  const base = globalThis.document?.baseURI;
  return base ? new URL(path.replace(/^\/+/, ''), base).href : path;
}

// generateRaw owns a private AbortController. Use the host's request builders
// and pass our signal to the transport without stopping ordinary chat.
export async function requestMain(ctx, text, tokens, signal, fetcher = globalThis.fetch, load = path => import(resolveHostModule(path))) {
  const api = ctx.mainApi;
  signal.throwIfAborted();
  if (api === 'openai') {
    const service = ctx.ChatCompletionService;
    if (typeof service?.presetToGeneratePayload !== 'function' || typeof service.sendRequest !== 'function' ||
        typeof ctx.getChatCompletionModel !== 'function') {
      throw new Error('当前酒馆版本不支持主连接独立请求，请升级酒馆或改用独立兼容端点');
    }
    const settings = ctx.chatCompletionSettings;
    const payload = await service.presetToGeneratePayload(settings,
      { stream_openai: false, ...(tokens ? { openai_max_tokens: tokens } : {}) },
      { model: ctx.getChatCompletionModel(settings), messages: [{ role: 'user', content: text }], stream: false });
    payload.stream = false;
    signal.throwIfAborted();
    const reply = await service.sendRequest(payload, true, signal);
    if (typeof reply === 'function') throw new Error('酒馆主连接返回了流式响应，未能提取文本');
    return typeof reply === 'string' ? reply : reply?.content;
  }

  const host = await load('/script.js');
  signal.throwIfAborted();
  // createRawPrompt expands macros inside its input. Format only a placeholder
  // and insert the unmodified judge text after the host has finished.
  const slot = '\uE000StoryGridPrompt\uE001';
  const template = host.createRawPrompt(slot, api, false, false, '', '');
  if (template.split(slot).length !== 2) throw new Error('酒馆主连接未能定位裁判提示词');
  const prompt = template.replace(slot, () => text);
  const length = tokens || host.amount_gen;
  let data;
  if (api === 'textgenerationwebui') {
    const { getTextGenGenerationData } = await load('/scripts/textgen-settings.js');
    data = await getTextGenGenerationData(prompt, length, false, false, null, 'quiet');
  } else if (api === 'novel') {
    const { nai_settings, novelai_settings, novelai_setting_names, getNovelGenerationData } =
      await load('/scripts/nai-settings.js');
    const preset = novelai_settings[novelai_setting_names[nai_settings.preset_settings_novel]];
    data = getNovelGenerationData(prompt, preset, length, false, false, null, 'quiet');
  } else if (api === 'kobold' || api === 'koboldhorde') {
    const { kai_settings, koboldai_settings, koboldai_setting_names, getKoboldGenerationData } =
      await load('/scripts/kai-settings.js');
    const preset = koboldai_settings[koboldai_setting_names[kai_settings.preset_settings]];
    data = kai_settings.preset_settings === 'gui'
      ? { prompt, gui_settings: true, max_length: length, max_context_length: ctx.maxContext, api_server: kai_settings.api_server }
      : getKoboldGenerationData(prompt, preset, length, ctx.maxContext, api === 'koboldhorde', 'quiet');
    if (api === 'koboldhorde') {
      const { generateHorde } = await load('/scripts/horde.js');
      signal.throwIfAborted();
      return ctx.extractMessageFromData(await generateHorde(prompt, data, signal, false), api);
    }
  } else {
    throw new Error('不支持的酒馆主连接类型：' + api);
  }
  signal.throwIfAborted();
  if (data && typeof data === 'object') {
    data.stream = false;
    if ('streaming' in data) data.streaming = false;
  }
  const response = await fetcher(resolveHostModule(host.getGenerateUrl(api)), {
    method: 'POST', headers: ctx.getRequestHeaders(), cache: 'no-cache', body: JSON.stringify(data), signal,
  });
  if (!response.ok) throw new Error('酒馆主连接 HTTP ' + response.status);
  const result = await response.json();
  if (result.error) throw new Error(result.response || result.error.message || '酒馆主连接生成失败');
  return ctx.extractMessageFromData(result, api);
}
