import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeText, splitIntoSentences, isMathArtifact, isReferenceStart, extractStandaloneReferenceNumber, shouldPreserveHyphen } from '../src/webviews/pdfViewer/textRules.ts';

test('splitIntoSentences: 基本断句', () => {
  assert.deepEqual(
    splitIntoSentences('We train a model. It works well! Does it scale? Yes.').map(s => s.trim()),
    ['We train a model.', 'It works well!', 'Does it scale?', 'Yes.']
  );
});

test('splitIntoSentences: 不在 et al. / Fig. / 人名缩写处断句', () => {
  const out = splitIntoSentences('As shown by Smith et al. in Fig. 3, the method works. Next we test.').map(s => s.trim());
  assert.equal(out.length, 2);
  assert.ok(out[0].includes('et al.') && out[0].includes('Fig. 3'));

  const initials = splitIntoSentences('Proposed by A. B. Smith for this task. Done.').map(s => s.trim());
  assert.equal(initials.length, 2);
});

test('splitIntoSentences: 中文标点', () => {
  assert.equal(splitIntoSentences('这是第一句。这是第二句！').length, 2);
});

test('splitIntoSentences: 尾部无标点的残句保留，过短片段丢弃', () => {
  assert.deepEqual(splitIntoSentences('Done. trailing words').map(s => s.trim()), ['Done.', 'trailing words']);
  assert.deepEqual(splitIntoSentences('a'), []);
});

test('splitIntoSentences: 拼回后与原文等价（占位符被还原）', () => {
  const text = 'See Fig. 2 and Eq. 4 by Wang et al. here. Then more.';
  assert.equal(splitIntoSentences(text).join(''), text);
});

test('splitIntoSentences: 句点后无空白（括号/引用/小数/URL）绝不丢弃字符', () => {
  const cases = [
    'A third potential way involves a circRNA (Figure 2c).Although less intuitive, this works. Next sentence.',
    'In addition, two studies suggest roles [33,34].In both cases the authors postulate sponging.',
    'The ratio was 3.14 and details are at https://example.org/a.b/c.html for review. Done!',
    '1. Short prefix sentence. Next sentence.',
    'First sentence!Second?Third.Trailing',
  ];
  for (const input of cases) {
    const sents = splitIntoSentences(input);
    assert.ok(sents.length >= 1, `应产出至少 1 句: ${input}`);
    assert.equal(
      sents.join('').replace(/\s+/g, ''),
      input.replace(/\s+/g, ''),
      `不能丢失任何非空白字符: ${input}`
    );
  }
  const figSents = splitIntoSentences(cases[0]);
  assert.ok(figSents.join(' ').includes('A third potential way'), '不能丢失括号句点前的首句');
  assert.ok(figSents.join(' ').includes('Although less intuitive'), '不能丢失括号句点后的内容');

  const refSents = splitIntoSentences(cases[1]);
  assert.ok(refSents.join(' ').includes('In addition, two studies'), '不能丢失方括号引用句点前的首句');
  assert.ok(refSents.join(' ').includes('In both cases'), '不能丢失方括号引用句点后的内容');
});

test('splitIntoSentences: 保留 1~4 位列表与参考文献编号前缀，不误并独立年份', () => {
  const ref10 = splitIntoSentences(
    '10. Conn SJ, Pillman KA, Toubia J, et al. The RNA binding protein Quaking regulates formation of circRNAs. Cell 2015.'
  ).map(s => s.trim());
  assert.ok(ref10[0].startsWith('10. Conn SJ'), `10. 应保留在首句: ${ref10[0]}`);

  const ref11 = splitIntoSentences('11. You X, Vlatkovic I, Babic A, et al. Neural circular RNAs. Nat Neurosci 2015.').map(s => s.trim());
  assert.ok(ref11[0].startsWith('11. You X'), `11. 应保留在首句: ${ref11[0]}`);

  const ref999 = splitIntoSentences('999. Final reference entry. Second sentence.').map(s => s.trim());
  assert.equal(ref999.length, 2);
  assert.ok(ref999[0].startsWith('999. Final reference entry.'), `999. 应保留在首句: ${ref999[0]}`);

  for (const input of [
    '[10] Author A. Title here.',
    '[10]. Author A. Title here.',
    '(10) Author B. Title here.',
    '(10). Author B. Title here.',
  ]) {
    const sents = splitIntoSentences(input).map(s => s.trim());
    assert.ok(sents.length >= 1 && (sents[0].startsWith('[10]') || sents[0].startsWith('(10)')), `应保留编号前缀: ${input} -> ${sents[0]}`);
  }

  const withYear = splitIntoSentences('(see Ref. 1). 2023. Next sentence.').map(s => s.trim());
  assert.ok(!withYear.some(s => s.startsWith('2023. Next')), `不应把独立年份 2023. 误并入下一句: ${JSON.stringify(withYear)}`);
});

test('shouldPreserveHyphen: 复合词前缀保留连字符，普通换行断词去除连字符', () => {
  // 常见学术复合前缀（单词边界匹配）
  assert.equal(shouldPreserveHyphen('levels of a pro-', 'proliferation'), true);
  assert.equal(shouldPreserveHyphen('a pro-', 'tumorigenic'), true);
  assert.equal(shouldPreserveHyphen('non-', 'coding'), true);
  assert.equal(shouldPreserveHyphen('co-', 'transcriptional'), true);
  assert.equal(shouldPreserveHyphen('anti-', 'oncogenic'), true);
  assert.equal(shouldPreserveHyphen('well-', 'known'), true);
  assert.equal(shouldPreserveHyphen('half-', 'lives'), true);
  assert.equal(shouldPreserveHyphen('single-', 'cell'), true);
  assert.equal(shouldPreserveHyphen('high-', 'throughput'), true);
  assert.equal(shouldPreserveHyphen(':141-', '157.'), true);

  // 普通断词与误匹配前缀边界应正常合并
  assert.equal(shouldPreserveHyphen('experi-', 'ments'), false);
  assert.equal(shouldPreserveHyphen('a dispro-', 'portionate'), false);
  assert.equal(shouldPreserveHyphen('cir-', 'cRNA'), false);
  assert.equal(shouldPreserveHyphen('circRNA-pro-', 'moting'), false);
  assert.equal(shouldPreserveHyphen('Inter-', 'estingly'), false);
  assert.equal(shouldPreserveHyphen('over-', 'came'), false);
  assert.equal(shouldPreserveHyphen('pro-', 'tein'), false);
  assert.equal(shouldPreserveHyphen('re-', 'sults'), false);
  assert.equal(shouldPreserveHyphen('de-', 'scribed'), false);
});

test('normalizeText: 全角数字、圆圈数字、项目符号', () => {
  assert.equal(normalizeText('１２３'), '123');
  assert.equal(normalizeText('① first'), '(1) first');
  assert.equal(normalizeText(' item'), '• item');
  assert.equal(normalizeText(''), '');
});

test('isMathArtifact', () => {
  assert.equal(isMathArtifact('\\alpha'), true);
  assert.equal(isMathArtifact('∑'), true);
  assert.equal(isMathArtifact('<='), true);
  assert.equal(isMathArtifact('word'), false);
  assert.equal(isMathArtifact('x'), false);
});

test('extractStandaloneReferenceNumber: 识别独立悬挂缩进编号', () => {
  assert.equal(extractStandaloneReferenceNumber('23.'), '23.');
  assert.equal(extractStandaloneReferenceNumber(' [23] '), '[23]');
  assert.equal(extractStandaloneReferenceNumber('(23)'), '(23)');
  assert.equal(extractStandaloneReferenceNumber('23'), '23');
  assert.equal(extractStandaloneReferenceNumber('23. Smith J. Title'), undefined);
  assert.equal(extractStandaloneReferenceNumber('2023'), undefined);
  assert.equal(extractStandaloneReferenceNumber('plain text'), undefined);
});

test('isReferenceStart: 常见参考文献起始格式', () => {
  assert.equal(isReferenceStart('[12] Smith J. Title'), true);
  assert.equal(isReferenceStart('12. Smith J. Title'), true);
  assert.equal(isReferenceStart('2019. Something'), false);
  assert.equal(isReferenceStart('Smith, J. (2019) Title'), true);
  assert.equal(isReferenceStart('plain body text'), false);
});

test('isReferenceStart: 参考文献区内的 hanging 缩进决定作者-年份样式', () => {
  assert.equal(isReferenceStart('Smith, J. Title of paper', true, true), true);
  assert.equal(isReferenceStart('Smith, J. Title of paper 2020', true, false), false);
});

import { computeParagraphMetrics } from '../src/webviews/pdfViewer/textRules.ts';

test('computeParagraphMetrics: 外接框与平均字号', () => {
  const m = computeParagraphMetrics([
    { x: 10, y: 20, width: 50, height: 10 },
    { x: 30, y: 35, width: 100, height: 12 }
  ]);
  assert.deepEqual(m, { x: 10, y: 20, width: 120, height: 27, fontSize: 11 });
});

test('computeParagraphMetrics: 单个 item', () => {
  assert.deepEqual(
    computeParagraphMetrics([{ x: 5, y: 6, width: 7, height: 8 }]),
    { x: 5, y: 6, width: 7, height: 8, fontSize: 8 }
  );
});

test('normalizeText 剥离未映射的私用区图标字形并保留常见项目符号', () => {
  assert.equal(normalizeText('Shan-Shan Wang \uE840, Jia Yuan'), 'Shan-Shan Wang , Jia Yuan');
  assert.equal(normalizeText('\uF0B7 item'), '• item');
});
