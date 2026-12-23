import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getByPath, renderBodyTemplate } from '../src/utils/engineHelpers.ts';

test('getByPath 按路径取值', () => {
  assert.equal(getByPath({ data: { translation: '好' } }, 'data.translation'), '好');
  assert.equal(getByPath({ a: 1 }, 'a.b.c'), undefined);
  assert.equal(getByPath(null, 'a'), undefined);
});

test('renderBodyTemplate 转义引号并替换全部占位符', () => {
  const body = renderBodyTemplate('{"a":"{{text}}","b":"{{text}}"}', 'say "hi"\n$&');
  assert.deepEqual(JSON.parse(body), { a: 'say "hi"\n$&', b: 'say "hi"\n$&' });
});

test('renderBodyTemplate 同时替换 {{text}} 与 {{target_lang}}', () => {
  const body = renderBodyTemplate('{"text":"{{text}}","target_lang":"{{target_lang}}"}', 'hello', 'ZH-TW');
  assert.deepEqual(JSON.parse(body), { text: 'hello', target_lang: 'ZH-TW' });
});

test('renderBodyTemplate 单次扫描：文本内的 {{target_lang}} 不会被二次替换', () => {
  const body = renderBodyTemplate(
    '{"text":"{{text}}","lang":"{{target_lang}}"}',
    'literal {{target_lang}} stays',
    'JA'
  );
  assert.deepEqual(JSON.parse(body), {
    text: 'literal {{target_lang}} stays',
    lang: 'JA'
  });
});

test('renderBodyTemplate 旧模板只含 {{text}} 时输出与旧实现一致', () => {
  const template = '{"q":"{{text}}"} ';
  const text = 'quote "x"';
  const legacy = template.split('{{text}}').join(JSON.stringify(text).slice(1, -1));
  assert.equal(renderBodyTemplate(template, text), legacy);
  assert.equal(renderBodyTemplate(template, text, 'ZH'), legacy);
});
