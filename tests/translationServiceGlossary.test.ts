import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

let capturedGlossaries: unknown[] = [];

beforeEach(() => {
  capturedGlossaries = [];
  (globalThis as any).__chunzenTestConfig = {
    'chunzen.translation': { priority: ['openai'] },
    'chunzen.translation.openai': {
      apiKey: 'k',
      baseUrl: 'https://api.example.com/v1',
      model: 'm',
      systemPrompt: ''
    },
    'chunzen.translation.baidu': { appId: 'app', secretKey: 'secret' },
    'chunzen.translation.deepl': { apiKey: 'dk', freeApi: true }
  };
  globalThis.fetch = (async (_input: any, init: any) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const system = body?.messages?.[0]?.content;
    if (typeof system === 'string') capturedGlossaries.push(system);
    return new Response(JSON.stringify({ choices: [{ message: { content: 'translated' } }] }), { status: 200 });
  }) as typeof fetch;
});

test('TranslationService 按当前目标语言过滤术语并注入（非 zh-CN 不再硬编码禁用）', async () => {
  const { GlossaryService } = await import('../src/services/glossaryService.ts');
  const { TranslationService } = await import('../src/services/translationService.ts');
  const store = new Map<string, unknown>();
  const context = {
    globalState: {
      get: (key: string) => store.get(key),
      update: (key: string, value: unknown) => { store.set(key, value); }
    },
    globalStorageUri: { fsPath: '/tmp/chunzen-test-storage', scheme: 'file', toString: () => 'file:///tmp/chunzen-test-storage' }
  } as any;
  const glossary = new GlossaryService(context);
  glossary.add('circRNA', '环状RNA', '生物医学', 'zh-CN');
  glossary.add('circRNA', 'circular RNA (ja)', '生物医学', 'ja');

  const service = new TranslationService(context, glossary);

  await service.translate('circRNA study', 'ja');
  const jaSystem = capturedGlossaries[capturedGlossaries.length - 1] as string;
  assert.match(jaSystem, /circRNA -> circular RNA \(ja\)/);
  assert.ok(!/环状RNA/.test(jaSystem));

  await service.translate('circRNA study', 'zh-CN');
  const zhSystem = capturedGlossaries[capturedGlossaries.length - 1] as string;
  assert.match(zhSystem, /circRNA -> 环状RNA/);

  // fr 无匹配术语：自然不注入，也不会拿 zh-CN 术语去混译
  await service.translate('circRNA study', 'fr');
  const frSystem = capturedGlossaries[capturedGlossaries.length - 1] as string;
  assert.ok(!/circRNA ->/.test(frSystem));

  // translateWithEngine 同样按目标语言过滤
  await service.translateWithEngine('openai', 'circRNA study', undefined, 'pt-BR');
  const ptSystem = capturedGlossaries[capturedGlossaries.length - 1] as string;
  assert.ok(!/circRNA ->/.test(ptSystem));
});
