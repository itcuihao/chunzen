import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { GlossaryService } from '../src/services/glossaryService.ts';

function makeContext(initial?: unknown) {
  const store = new Map<string, unknown>();
  if (initial !== undefined) store.set('chunzen.glossary', initial);
  return {
    globalState: {
      get: (key: string) => store.get(key),
      update: (key: string, value: unknown) => { store.set(key, value); }
    }
  } as any;
}

test('59 条预置术语全部显式标记 targetLang: zh-CN', () => {
  const service = new GlossaryService(makeContext());
  const terms = service.getAll();
  assert.equal(terms.length, 59);
  for (const term of terms) {
    assert.equal(term.targetLang, 'zh-CN', `${term.source} 缺少 targetLang`);
  }
});

test('历史未带 targetLang 的条目兼容视为 zh-CN（不丢数据）', () => {
  const service = new GlossaryService(makeContext([
    { id: 'legacy-1', source: 'Attention', target: '注意力' }
  ]));
  const terms = service.getAll();
  assert.equal(terms.length, 1);
  assert.equal(terms[0].source, 'Attention');
  assert.equal(terms[0].targetLang, 'zh-CN');
});

test('add / update 支持 targetLang，缺省按 zh-CN', () => {
  const service = new GlossaryService(makeContext());
  const ja = service.add('Attention', 'アテンション', '计算机与人工智能', 'ja');
  assert.equal(ja.targetLang, 'ja');
  const zh = service.add('Attention', '注意力', '计算机与人工智能');
  assert.equal(zh.targetLang, 'zh-CN');

  const updated = service.update(ja.id, 'Attention', '注意機構', '计算机与人工智能', 'ja');
  assert.equal(updated?.targetLang, 'ja');
  const kept = service.update(zh.id, 'Attention2', '注意力2');
  assert.equal(kept?.targetLang, 'zh-CN');
});

test('getMatchingTerms: 传入 targetLang 时仅返回该语言条目（未标记按 zh-CN）', () => {
  const service = new GlossaryService(makeContext([
    { id: 'legacy', source: 'Transformer', target: 'Transformer-zh' },
    { id: 'ja', source: 'Transformer', target: 'Transformer-ja', targetLang: 'ja' },
    { id: 'pt', source: 'Transformer', target: 'Transformer-pt', targetLang: 'pt-BR' }
  ]));

  const zhMatched = service.getMatchingTerms('Transformer model', 'zh-CN');
  assert.deepEqual(zhMatched.map((t) => t.id), ['legacy']);
  const jaMatched = service.getMatchingTerms('Transformer model', 'ja');
  assert.deepEqual(jaMatched.map((t) => t.id), ['ja']);
  const ptMatched = service.getMatchingTerms('Transformer model', 'pt-BR');
  assert.deepEqual(ptMatched.map((t) => t.id), ['pt']);
  const frMatched = service.getMatchingTerms('Transformer model', 'fr');
  assert.deepEqual(frMatched, []);

  // 不传 targetLang 保持历史行为：返回全部匹配
  assert.equal(service.getMatchingTerms('Transformer model').length, 3);
});

test('importFromFile 支持 targetLang（JSON 字段与默认值）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chunzen-glossary-'));
  const jsonFile = path.join(dir, 'terms.json');
  fs.writeFileSync(jsonFile, JSON.stringify([
    { source: 'Diffusion', target: '扩散', category: '计算机与人工智能', targetLang: 'ja' },
    { source: 'Diffusion', target: 'Difusão', category: '通用学术' }
  ]));
  const csvFile = path.join(dir, 'terms.csv');
  fs.writeFileSync(csvFile, 'Gradient,梯度,通用学术\n');

  try {
    const service = new GlossaryService(makeContext());
    const before = service.getAll().length;
    const imported = await service.importFromFile(jsonFile, '通用学术', 'pt-BR');
    assert.equal(imported, 2);
    const all = service.getAll();
    assert.equal(all.length, before + 2);
    const ja = all.find((t) => t.source === 'Diffusion' && t.target === '扩散');
    assert.equal(ja?.targetLang, 'ja');
    const pt = all.find((t) => t.source === 'Diffusion' && t.target === 'Difusão');
    assert.equal(pt?.targetLang, 'pt-BR');

    const csvImported = await service.importFromFile(csvFile, '通用学术', 'pt-BR');
    assert.equal(csvImported, 1);
    assert.equal(service.getAll().find((t) => t.source === 'Gradient')?.targetLang, 'pt-BR');
    // 按语言过滤：Gradient 只在 pt-BR 命中
    assert.equal(service.getMatchingTerms('Gradient descent', 'zh-CN').some((t) => t.source === 'Gradient'), false);
    assert.equal(service.getMatchingTerms('Gradient descent', 'pt-BR').some((t) => t.source === 'Gradient'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
