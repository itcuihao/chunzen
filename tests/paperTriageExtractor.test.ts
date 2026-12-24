import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSkimRequest,
  extractPaperTriage,
  normalizeCaptionMatchText,
  normalizeTriageComment,
  parseSkimResponse,
  resolvePaperQuality,
  SKIM_TOTAL_PROMPT_LIMIT,
  SKIM_USER_TEXT_LIMIT,
} from '../src/services/paperTriageExtractor.ts';
import { PaperTriageService } from '../src/services/paperTriageService.ts';
import type { PaperSkimSource, TriageParagraph } from '../src/types/models.ts';

function para(
  pageNumber: number,
  id: string,
  text: string,
  extra: Partial<TriageParagraph> = {}
): TriageParagraph {
  return { pageNumber, id, text, ...extra };
}

test('提取 Figure/Fig./Table/Tab. 及补充材料前缀，保留完整图例', () => {
  const { captions } = extractPaperTriage([
    para(1, 'p1', 'Figure 1. Overall workflow of the proposed method.', { blockType: 'figure-caption' }),
    para(1, 'p2', 'Fig. 2 | Quantitative comparison across datasets.', { blockType: 'figure-caption' }),
    para(2, 'p3', 'Table 1: Patient characteristics and outcomes.', { blockType: 'table' }),
    para(2, 'p4', 'Tab. 2. Ablation study results.', { blockType: 'table' }),
    para(3, 'p5', 'Supplementary Figure S1. Additional sensitivity analysis.', { blockType: 'figure-caption' }),
    para(4, 'p6', 'Extended Data Fig. 1. Extended validation cohort.', { blockType: 'figure-caption' }),
    para(5, 'p7', 'Table S1. Supplementary summary statistics.', { blockType: 'table' }),
  ], 'scan-a');

  assert.equal(captions.length, 7);
  assert.deepEqual(captions.map(c => c.kind), ['figure', 'figure', 'table', 'table', 'figure', 'figure', 'table']);
  assert.equal(captions[0].label, 'Figure 1');
  assert.equal(captions[1].label, 'Fig. 2');
  assert.equal(captions[3].label, 'Tab. 2');
  assert.equal(captions[4].label, 'Supplementary Figure S1');
  assert.equal(captions[5].label, 'Extended Data Fig. 1');
  assert.equal(captions[6].label, 'Table S1');
  assert.ok(captions[0].text.includes('Overall workflow'));
  assert.ok(captions.every(c => c.id.startsWith('scan-a:p')));
  assert.equal(captions[0].pageNumber, 1);
});

test('排除重复噪声与线条，但对被误跳过原因的强图例保守恢复', () => {
  const { captions } = extractPaperTriage([
    para(1, 'n1', 'Downloaded from https://example.org by user', { skipped: true, skipReason: 'repeated-noise' }),
    para(1, 'n2', 'Figure 9. Noise caption that must be excluded', { skipped: true, skipReason: 'repeated-noise' }),
    para(1, 'l1', '────────', { lineMarker: 'horizontal-rule' }),
    para(1, 'r1', 'Figure 3. Caption recovered from author-zone skip', { skipped: true, skipReason: 'header-or-authors' }),
    para(1, 'r2', 'Table 4. Caption recovered from edge-metadata skip', { skipped: true, skipReason: 'edge-metadata' }),
  ], 's');

  assert.deepEqual(captions.map(c => c.label), ['Figure 3', 'Table 4']);
});

test('参考文献区忽略 Fig. 引用，后置补充材料恢复图例识别', () => {
  const { captions } = extractPaperTriage([
    para(1, 'a', 'Figure 1. Main body figure.'),
    para(2, 'refs', 'References'),
    para(2, 'ref1', '[1] Smith J. Fig. 1 shows a related method. 2020.'),
    para(2, 'ref2', 'Table 2. This is a reference entry, not a caption.'),
    para(3, 'sup', 'Supplemental Material'),
    para(3, 's1', 'Figure S1. Supplementary figure after references.'),
    para(3, 's2', 'Table S1. Supplementary table after references.'),
    para(4, 'ext', 'Extended Data'),
    para(4, 'e1', 'Extended Data Fig. 2. Validation on held-out cohort.'),
  ], 's');

  assert.deepEqual(captions.map(c => c.label), [
    'Figure 1',
    'Figure S1',
    'Table S1',
    'Extended Data Fig. 2',
  ]);
});

test('图例跨段/跨页续接并遇到新标题停止，重复编号不合并', () => {
  const { captions } = extractPaperTriage([
    para(1, 'c1', 'Figure 1. Long caption starts here', {
      blockType: 'figure-caption',
      x: 20, y: 600, width: 400, height: 12, columnIndex: 0,
    }),
    para(1, 'c2', 'and continues on the same page without a full stop', {
      blockType: 'figure-caption',
      x: 20, y: 614, width: 400, height: 12, columnIndex: 0,
    }),
    para(1, 'h1', '2. Methods', { blockType: 'heading' }),
    para(1, 'b1', 'Methods body text that must not be swallowed.'),
    para(2, 'c3', 'Figure 1. Duplicate label on another page with a fresh caption.'),
    para(3, 'c4', 'Figure 2. Caption ending without period', {
      blockType: 'figure-caption',
      x: 20, y: 700, width: 400, height: 12, columnIndex: 0,
    }),
    para(4, 'c5', 'continued onto the next page', {
      blockType: 'figure-caption',
      x: 20, y: 80, width: 400, height: 12, columnIndex: 0,
    }),
  ], 's');

  assert.equal(captions.length, 3);
  assert.ok(captions[0].text.includes('continues on the same page'));
  assert.ok(!captions[0].text.includes('Methods body'));
  assert.equal(captions[1].label, 'Figure 1');
  assert.notEqual(captions[0].id, captions[1].id);
  assert.equal(captions[1].anchor.occurrence, 1);
  assert.equal(captions[2].label, 'Figure 2');
  assert.ok(captions[2].text.includes('continued onto the next page'));
  assert.deepEqual(captions[2].continuationPages, [4]);
});

test('提取 Abstract、Introduction 首尾段、Conclusion/Discussion/Limitations，缺失不虚构', () => {
  const { skimSource } = extractPaperTriage([
    para(1, 't', 'Title'),
    para(1, 'ab', 'Abstract: We address a major gap in causal inference.'),
    para(1, 'i0', '1. Introduction'),
    para(1, 'i1', 'First intro paragraph.'),
    para(1, 'i2', 'Middle intro paragraph.'),
    para(1, 'i3', 'Last intro paragraph.'),
    para(2, 'c0', '3. Conclusion'),
    para(2, 'c1', 'We conclude the method works.'),
    para(2, 'd0', '4. Discussion'),
    para(2, 'd1', 'Discussion paragraph.'),
    para(2, 'l0', 'Limitations'),
    para(2, 'l1', 'Small sample size.'),
    para(2, 'cap', 'Figure 1. Caption for skim summary.'),
  ], 's');

  assert.ok(skimSource.abstract.includes('causal inference'));
  assert.equal(skimSource.introFirst, 'First intro paragraph.');
  assert.equal(skimSource.introLast, 'Last intro paragraph.');
  assert.ok(skimSource.conclusion.includes('method works'));
  assert.ok(skimSource.discussion.includes('Discussion paragraph'));
  assert.ok(skimSource.limitations.includes('Small sample size'));
  assert.equal(skimSource.captions.length, 1);
  assert.equal(skimSource.captions[0].label, 'Figure 1');

  const missing = extractPaperTriage([
    para(1, 'a', 'Abstract: Only an abstract is present.'),
  ], 's').skimSource;
  assert.equal(missing.introFirst, '');
  assert.equal(missing.introLast, '');
  assert.equal(missing.conclusion, '');
  assert.equal(missing.discussion, '');
  assert.equal(missing.limitations, '');
});

test('buildSkimRequest 遵守长度上限，保留各切片，缺失不虚构，空输入返回 insufficient-source', () => {
  const longText = 'A'.repeat(9000);
  const unicode = '研究结果非常显著。'.repeat(400);
  const captions = Array.from({ length: 60 }, (_, i) => ({
    kind: 'figure' as const,
    label: `Figure ${i + 1}`,
    text: `Caption ${i + 1} ` + 'x'.repeat(300),
  }));
  const source: PaperSkimSource = {
    abstract: longText,
    introFirst: longText,
    introLast: unicode,
    conclusion: longText,
    discussion: unicode,
    limitations: longText,
    captions,
    totalBodyChars: 100000,
    quality: 'ok',
  };
  const request = buildSkimRequest(source, 'zh-CN');
  assert.equal(request.ok, true);
  if (!request.ok) return;
  assert.ok(request.userText.length <= SKIM_USER_TEXT_LIMIT);
  assert.ok(request.systemPrompt.length + request.userText.length <= SKIM_TOTAL_PROMPT_LIMIT);
  assert.ok(request.userText.includes('[Abstract]'));
  assert.ok(request.userText.includes('[Introduction - last paragraph]'));
  assert.ok(request.userText.includes('[Limitations]'));
  assert.ok(request.userText.includes('Figure 1'));
  assert.ok(request.systemPrompt.includes('Simplified Chinese'));

  const enRequest = buildSkimRequest({
    abstract: '',
    introFirst: '',
    introLast: '',
    conclusion: 'Conclusion text.',
    discussion: '',
    limitations: '',
    captions: [],
    totalBodyChars: 1000,
    quality: 'ok',
  }, 'en');
  assert.equal(enRequest.ok, true);
  if (enRequest.ok) {
    assert.ok(enRequest.userText.includes('Conclusion text.'));
    assert.ok(!enRequest.userText.includes('[Abstract]'));
    assert.ok(enRequest.systemPrompt.includes('English'));
  }

  const empty = buildSkimRequest({
    abstract: '',
    introFirst: '',
    introLast: '',
    conclusion: '',
    discussion: '',
    limitations: '',
    captions: [],
    totalBodyChars: 0,
    quality: 'limited',
  }, 'zh-CN');
  assert.equal(empty.ok, false);
  if (!empty.ok) assert.equal(empty.reason, 'insufficient-source');
});

test('buildSkimRequest 对几乎覆盖全文的短正文进一步截取，不整篇发送', () => {
  const body = 'This is a short paper paragraph that contains the whole body text. '.repeat(30);
  const request = buildSkimRequest({
    abstract: body,
    introFirst: body,
    introLast: '',
    conclusion: body,
    discussion: '',
    limitations: '',
    captions: [],
    totalBodyChars: body.length * 3,
    quality: 'ok',
  }, 'zh-CN');
  assert.equal(request.ok, true);
  if (!request.ok) return;
  assert.ok(request.userText.length <= SKIM_USER_TEXT_LIMIT);
  assert.ok(request.userText.length < body.length * 3);
});

test('parseSkimResponse 支持严格 JSON、代码围栏、前后说明与中英文栏目文本', () => {
  const json = JSON.stringify({
    problem: 'Gap text',
    method: 'Method text',
    results: 'Results text',
    limitations: 'Limitations text',
  });
  const strict = parseSkimResponse(json);
  assert.equal(strict.ok, true);
  if (strict.ok) assert.equal(strict.value.problem, 'Gap text');

  const fenced = parseSkimResponse('```json\n' + json + '\n```');
  assert.equal(fenced.ok, true);

  const prefixed = parseSkimResponse(`Here is the summary:\n${json}\nThanks.`);
  assert.equal(prefixed.ok, true);

  const zhText = parseSkimResponse([
    '解决痛点：现有方法成本高。',
    '核心方法：提出轻量模型。',
    '关键结果：准确率提升 5%。',
    '局限与边界：仅在单一数据集验证。',
  ].join('\n'));
  assert.equal(zhText.ok, true);
  if (zhText.ok) {
    assert.ok(zhText.value.problem.includes('成本高'));
    assert.ok(zhText.value.limitations.includes('单一数据集'));
  }

  const enText = parseSkimResponse([
    '## Problem',
    'Sample size is small.',
    '**Method**: Bootstrap aggregation.',
    '**Results**: Variance drops.',
    'Limitations: Single cohort.',
  ].join('\n'));
  assert.equal(enText.ok, true);
  if (enText.ok) {
    assert.ok(enText.value.method.includes('Bootstrap'));
    assert.ok(enText.value.limitations.includes('Single cohort'));
  }
});

test('parseSkimResponse 拒绝畸形、缺栏、空栏、任意散文与超长输出', () => {
  assert.equal(parseSkimResponse('').ok, false);
  assert.equal(parseSkimResponse('{bad json').ok, false);
  assert.equal(parseSkimResponse('{"problem":"a","method":"b"}').ok, false);
  assert.equal(parseSkimResponse('{"problem":"","method":"b","results":"c","limitations":"d"}').ok, false);
  assert.equal(parseSkimResponse('This is just free prose without headings.').ok, false);
  assert.equal(parseSkimResponse('x'.repeat(20001)).ok, false);
  const oversized = parseSkimResponse(JSON.stringify({
    problem: 'p'.repeat(3000),
    method: 'm'.repeat(3000),
    results: 'r'.repeat(3000),
    limitations: 'l'.repeat(3000),
  }));
  assert.equal(oversized.ok, true);
  if (oversized.ok) {
    assert.ok(oversized.value.problem.length <= 2000);
  }
});

test('resolvePaperQuality 保留 0/false，未知不推断，撤稿仅 true', () => {
  const quality = resolvePaperQuality(
    { year: 2024, citedByCount: 0, isOpenAccess: false, isRetracted: undefined },
    { name: 'J', impactFactor: '5.0', casRanking: '一区', citedByCount: 99, isOpenAccess: true }
  );
  assert.equal(quality.year, 2024);
  assert.equal(quality.citedByCount, 0);
  assert.equal(quality.isOpenAccess, false);
  assert.equal(quality.impactFactor, '5.0');
  assert.equal(quality.casRanking, '一区');
  assert.equal(quality.isRetracted, false);

  const fallback = resolvePaperQuality(undefined, {
    name: 'J',
    publishYear: '2020',
    citedByCount: 12,
    isOpenAccess: true,
  });
  assert.equal(fallback.year, '2020');
  assert.equal(fallback.citedByCount, 12);
  assert.equal(fallback.isOpenAccess, true);

  const unknown = resolvePaperQuality(undefined, null);
  assert.equal(unknown.year, undefined);
  assert.equal(unknown.citedByCount, undefined);
  assert.equal(unknown.isOpenAccess, undefined);
  assert.equal(unknown.isRetracted, false);

  const retracted = resolvePaperQuality({ isRetracted: true }, null);
  assert.equal(retracted.isRetracted, true);
});

test('normalizeTriageComment 单行化并限制 280 个 UTF-16 码元', () => {
  const normalized = normalizeTriageComment('line1\nline2\r\n' + 'a'.repeat(400));
  assert.ok(!normalized.includes('\n'));
  assert.ok(!normalized.includes('\r'));
  assert.equal(normalized.length, 280);
  assert.ok(normalizeCaptionMatchText('  <b>Figure 1.</b>  Test ').startsWith('figure 1'));
});

class FakeStorage {
  data = new Map<string, unknown>();
  writes: unknown[] = [];
  failCount = 0;

  get<T>(key: string, defaultValue: T): T {
    return (this.data.has(key) ? this.data.get(key) : defaultValue) as T;
  }

  async update(key: string, value: unknown): Promise<void> {
    this.writes.push(value);
    if (this.failCount > 0) {
      this.failCount -= 1;
      throw new Error('simulated write failure');
    }
    this.data.set(key, value);
  }
}

test('PaperTriageService 按指纹优先/URI 回退，并支持指纹迁移与字段级合并', async () => {
  const storage = new FakeStorage();
  const service = new PaperTriageService(storage);

  // URI fallback record before fingerprint is known
  const first = await service.updateTriage({ pdfUri: 'file:///a.pdf' }, { decision: 'skim', comment: 'first note' });
  assert.equal(first.ok, true);
  assert.equal(service.get('file:///a.pdf')?.decision, 'skim');

  // Same fingerprint from a different URI shares the migrated record
  const resolved = await service.resolveFingerprint('file:///a.pdf', 'fp-1');
  assert.equal(resolved.ok, true);
  assert.equal(resolved.record?.pdfFingerprint, 'fp-1');
  assert.equal(service.get('file:///other.pdf', 'fp-1')?.comment, 'first note');

  // Same URI with a different known fingerprint must not overwrite the old record
  await service.updateTriage({ pdfUri: 'file:///a.pdf', fingerprint: 'fp-2' }, { decision: 'skip' });
  assert.equal(service.get('file:///a.pdf', 'fp-1')?.decision, 'skim');
  assert.equal(service.get('file:///a.pdf', 'fp-2')?.decision, 'skip');
  // Without fingerprint we must not return an old fingerprint record
  assert.equal(service.get('file:///a.pdf'), undefined);
});

test('PaperTriageService 双记录合并保留显式清空，不复活旧值', async () => {
  const storage = new FakeStorage();
  const service = new PaperTriageService(storage);
  await service.updateTriage({ pdfUri: 'file:///a.pdf' }, { decision: 'skim', comment: 'fallback note' });
  await service.putSkim({ pdfUri: 'file:///a.pdf' }, 'en', {
    problem: 'p', method: 'm', results: 'r', limitations: 'l',
  });
  // Existing fingerprint record with explicit clear + own language cache
  await service.updateTriage({ pdfUri: 'file:///b.pdf', fingerprint: 'fp-x' }, { decision: null });
  await service.putSkim({ pdfUri: 'file:///b.pdf', fingerprint: 'fp-x' }, 'zh-CN', {
    problem: 'p2', method: 'm2', results: 'r2', limitations: 'l2',
  });

  const merged = await service.resolveFingerprint('file:///a.pdf', 'fp-x');
  assert.equal(merged.ok, true);
  const record = service.get('file:///b.pdf', 'fp-x');
  assert.ok(record);
  // Explicitly cleared decision must not be revived from the fallback record
  assert.equal(record?.decision, null);
  // Missing comment is backfilled
  assert.equal(record?.comment, 'fallback note');
  // Existing language cache kept, missing language cache backfilled
  assert.equal(record?.skims['zh-CN']?.problem, 'p2');
  assert.equal(record?.skims.en?.problem, 'p');
});

test('PaperTriageService 写失败返回结构化失败，后续写入不被阻断，字段并发合并', async () => {
  const storage = new FakeStorage();
  const service = new PaperTriageService(storage);

  storage.failCount = 1;
  const failed = await service.updateTriage({ pdfUri: 'file:///a.pdf' }, { decision: 'skim' });
  assert.equal(failed.ok, false);
  assert.equal(failed.errorCode, 'save-failed');

  const ok = await service.updateTriage({ pdfUri: 'file:///a.pdf' }, { comment: 'next write' });
  assert.equal(ok.ok, true);
  assert.equal(service.get('file:///a.pdf')?.decision, 'skim');
  assert.equal(service.get('file:///a.pdf')?.comment, 'next write');

  // Concurrent field updates merge on latest memory value
  const [p1, p2] = await Promise.all([
    service.updateTriage({ pdfUri: 'file:///a.pdf' }, { decision: 'read-later' }),
    service.updateTriage({ pdfUri: 'file:///a.pdf' }, { comment: 'merged' }),
  ]);
  assert.equal(p1.ok, true);
  assert.equal(p2.ok, true);
  const finalRecord = service.get('file:///a.pdf');
  assert.equal(finalRecord?.decision, 'read-later');
  assert.equal(finalRecord?.comment, 'merged');

  // Skim cache per language
  await service.putSkim({ pdfUri: 'file:///a.pdf' }, 'zh-CN', {
    problem: '痛点', method: '方法', results: '结果', limitations: '局限',
  });
  await service.putSkim({ pdfUri: 'file:///a.pdf' }, 'en', {
    problem: 'gap', method: 'method', results: 'results', limitations: 'limits',
  });
  const cached = service.get('file:///a.pdf');
  assert.equal(cached?.skims['zh-CN']?.problem, '痛点');
  assert.equal(cached?.skims.en?.problem, 'gap');
  await service.flush();
});
