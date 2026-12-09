import test from 'node:test';
import assert from 'node:assert/strict';
import { parseJSON } from '../src/llm.js';

const emptyMessage = '裁判返回为空（可能触发接口风控或思考额度不足）';
const multipleMessage = '裁判返回了多个 JSON 对象，请检查预设是否夹带状态栏或多余花括号';

test('空字符串及纯空白响应给出独立的空响应提示', () => {
  for (const raw of ['', ' \t\r\n', '\u2003\ufeff']) {
    assert.throws(() => parseJSON(raw), { message: emptyMessage });
  }
});

test('没有 JSON 对象时提示缺少对象，预览取原文而非清理后的文本', () => {
  for (const raw of [
    '暂时无法完成请求。',
    '<think>正在检查格式。</think>\n暂未得出结果。',
    '```json\n\n```',
    '```json\n暂未得出结果。\n```',
  ]) {
    assert.throws(() => parseJSON(raw), {
      message: '裁判未返回 JSON 对象（返回开头：' + raw + '）',
    });
  }
});

test('原文预览最多保留 60 个 Unicode 字符，不截断代理对或回显余文', () => {
  const beginning = '😀'.repeat(59) + '终';
  assert.throws(() => parseJSON(beginning + '不应展示的后文'), {
    message: '裁判未返回 JSON 对象（返回开头：' + beginning + '…）',
  });
  const exactlySixty = '😀'.repeat(60);
  assert.throws(() => parseJSON(exactlySixty), {
    message: '裁判未返回 JSON 对象（返回开头：' + exactlySixty + '）',
  });
});

test('多个对象、多个围栏及围栏外多余对象均指出预设夹带风险并附原文预览', () => {
  for (const raw of [
    '{"ok":true}\n{"status":"extra"}',
    '```json\n{}\n```\n```json\n{}\n```',
    '```json\n{}\n```\n{}',
    '```json\n{} {}\n```',
  ]) {
    assert.throws(() => parseJSON(raw), {
      message: multipleMessage + '（返回开头：' + raw + '）',
    });
  }
});

test('多个对象错误同样只预览原文前 60 个字符', () => {
  const beginning = '🗺️'.repeat(30);
  assert.throws(() => parseJSON(beginning + '\n{}\n{}'), {
    message: multipleMessage + '（返回开头：' + beginning + '…）',
  });
});

test('预览不绕过类型及百万字符长度保护', () => {
  for (const raw of [undefined, null, 123, {}, [], '甲'.repeat(1000001)]) {
    assert.throws(() => parseJSON(raw), { message: '裁判返回为空或过长' });
  }
});

test('错误分类不从围栏说明、数组或危险键中挽救对象，也不吞括号错误', () => {
  assert.throws(() => parseJSON('```json\n说明文字 {}\n```'), {
    message: '裁判未返回单个合法 JSON 对象',
  });
  for (const raw of ['[]', '[{"ok":true}]', '```json\n[{"ok":true}]\n```']) {
    assert.throws(() => parseJSON(raw), { message: '裁判必须返回 JSON 对象' });
  }
  for (const raw of ['{"__proto__":{}}', '{"nested":{"constructor":{}}}']) {
    assert.throws(() => parseJSON(raw), { message: '裁判未返回单个合法 JSON 对象' });
  }
  assert.throws(() => parseJSON('{"ok":true'), { message: 'JSON 括号不完整' });
});
