import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { BaiduEngine } from '../src/services/engines/baiduEngine.ts';
import { DeepLEngine } from '../src/services/engines/deeplEngine.ts';
import { CustomHttpEngine, OpenAIEngine } from '../src/services/engines/openaiEngine.ts';

const originalFetch = globalThis.fetch;

beforeEach(() => {
  (globalThis as any).__chunzenTestConfig = {
    'chunzen.translation.baidu': { appId: 'app', secretKey: 'secret' },
    'chunzen.translation.deepl': { apiKey: 'k', freeApi: true },
    'chunzen.translation.custom': {
      url: 'https://custom.example/translate',
      headers: {},
      responsePath: 'result'
    }
  };
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test('百度引擎按目标语言映射 to，目标为 en 时 from=auto', async () => {
  const urls: string[] = [];
  globalThis.fetch = (async (input: any) => {
    urls.push(String(input));
    return new Response(JSON.stringify({ trans_result: [{ dst: 'ok' }] }), { status: 200 });
  }) as typeof fetch;

  const engine = new BaiduEngine();
  await engine.translate('hello', undefined, 'ja');
  await engine.translate('hello', undefined, 'en');
  const ja = new URL(urls[0]);
  const en = new URL(urls[1]);
  assert.equal(ja.searchParams.get('to'), 'jp');
  assert.equal(ja.searchParams.get('from'), 'en');
  assert.equal(en.searchParams.get('to'), 'en');
  assert.equal(en.searchParams.get('from'), 'auto');
});

test('DeepL 引擎按目标语言映射 target_lang；目标 en 省略 source_lang', async () => {
  const bodies: any[] = [];
  globalThis.fetch = (async (_input: any, init: any) => {
    bodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ translations: [{ text: 'ok' }] }), { status: 200 });
  }) as typeof fetch;

  const engine = new DeepLEngine();
  await engine.translate('hello', undefined, 'zh-TW');
  await engine.translate('hello', undefined, 'en');
  assert.equal(bodies[0].target_lang, 'ZH-HANT');
  assert.equal(bodies[0].source_lang, 'EN');
  assert.equal(bodies[1].target_lang, 'EN');
  assert.equal('source_lang' in bodies[1], false);
});

test('OpenAI 兼容引擎默认/自定义/多 Profile 均遵循目标语言，且仅 zh-CN 注入术语', async () => {
  const bodies: any[] = [];
  globalThis.fetch = (async (_input: any, init: any) => {
    bodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 });
  }) as typeof fetch;

  const engine = new OpenAIEngine();
  const glossary = [{ id: '1', source: 'circRNA', target: '环状RNA' }];

  // 默认 prompt：按目标语言重生成
  (globalThis as any).__chunzenTestConfig['chunzen.translation.openai'] = {
    apiKey: 'k1',
    baseUrl: 'https://api.example.com/v1',
    model: 'm1',
    systemPrompt: ''
  };
  await engine.translate('hello', undefined, 'ja', glossary);
  assert.match(bodies[0].messages[0].content, /Japanese|日本語/);
  assert.ok(!/circRNA/.test(bodies[0].messages[0].content));

  // 自定义 prompt：替换 {{target_language}} 并追加目标语言指令
  (globalThis as any).__chunzenTestConfig['chunzen.translation.openai'].systemPrompt = 'Translate to {{target_language}} only.';
  await engine.translate('hello', undefined, 'fr', glossary);
  assert.match(bodies[1].messages[0].content, /Translate to French only\./);
  assert.match(bodies[1].messages[0].content, /French/);

  // 多 Profile：每个 Profile 的自定义 prompt 也遵循目标语言
  (globalThis as any).__chunzenTestConfig['chunzen.translation.openai'].profiles = [
    {
      id: 'p1',
      name: 'P1',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'k1',
      model: 'm1',
      systemPrompt: 'Use {{target_language}}.',
      enabled: true
    }
  ];
  await engine.translate('hello', undefined, 'de', glossary);
  assert.match(bodies[2].messages[0].content, /Use German\./);
  assert.match(bodies[2].messages[0].content, /German/);

  // zh-CN 才注入术语表
  await engine.translate('hello', undefined, 'zh-CN', glossary);
  assert.match(bodies[3].messages[0].content, /circRNA -> 环状RNA/);
});

test('自定义 HTTP 引擎把 {{target_lang}} 替换为目标语言码', async () => {
  const bodies: any[] = [];
  globalThis.fetch = (async (_input: any, init: any) => {
    bodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ result: 'ok' }), { status: 200 });
  }) as typeof fetch;

  const engine = new CustomHttpEngine();
  await engine.translate('hello', undefined, 'ja');
  await engine.translate('hello', undefined, 'zh-CN');
  assert.deepEqual(bodies[0], { text: 'hello', target_lang: 'JA' });
  assert.deepEqual(bodies[1], { text: 'hello', target_lang: 'ZH' });
});
