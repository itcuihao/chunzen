import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AnnotatedPara } from '../src/webviews/sidePanel/paragraphLayout.ts';
import {
  isHeadingContinuation,
  isCollapsibleNoiseSkip,
  previousSemanticParagraph,
  getParagraphColumnIndex,
  groupParagraphsIntoBlocks,
  findMissingTranslatableParagraphs
} from '../src/webviews/sidePanel/paragraphLayout.ts';

const para = (over: Partial<AnnotatedPara> & { id: string }): AnnotatedPara => ({
  text: '', role: 'body', ...over
});

test('isHeadingContinuation: 前一标题未结束且当前为短标题行时视为续行', () => {
  const prev = para({ id: 'a', text: 'Deep Learning for', role: 'heading' });
  assert.equal(isHeadingContinuation(prev, para({ id: 'b', text: 'Medical Imaging', role: 'heading' })), true);
  assert.equal(isHeadingContinuation(prev, para({ id: 'b', text: 'and more', role: 'heading' })), true);
});

test('isHeadingContinuation: 前一段以句末标点结束、非标题、被跳过时不是续行', () => {
  const heading = (text: string) => para({ id: 'x', text, role: 'heading' });
  assert.equal(isHeadingContinuation(heading('Done.'), heading('Next')), false);
  assert.equal(isHeadingContinuation(para({ id: 'p', text: 'body', role: 'body' }), heading('Next')), false);
  assert.equal(isHeadingContinuation(heading('Title'), para({ id: 'c', text: 'Next', role: 'heading', skipped: true })), false);
  assert.equal(isHeadingContinuation(undefined, heading('Next')), false);
});

test('isCollapsibleNoiseSkip: 水印/链接/重复噪声/表格图片/页眉元数据类跳过可折叠', () => {
  assert.equal(isCollapsibleNoiseSkip(para({ id: 'a', skipped: true, skipReason: 'Watermark' })), true);
  assert.equal(isCollapsibleNoiseSkip(para({ id: 'a', skipped: true, skipReason: 'table-image' })), true);
  assert.equal(isCollapsibleNoiseSkip(para({ id: 'a', skipped: true, skipReason: 'header-or-authors' })), true);
  assert.equal(isCollapsibleNoiseSkip(para({ id: 'a', skipped: true, skipReason: 'edge-metadata' })), true);
  assert.equal(isCollapsibleNoiseSkip(para({ id: 'a', skipped: true, skipReason: 'top-metadata' })), true);
  assert.equal(isCollapsibleNoiseSkip(para({ id: 'a', skipped: true, skipReason: 'header' })), false);
  assert.equal(isCollapsibleNoiseSkip(para({ id: 'a', skipped: true, skipReason: 'unknown-reason' })), false);
  assert.equal(isCollapsibleNoiseSkip(para({ id: 'a', skipped: false, skipReason: 'watermark' })), false);
  assert.equal(isCollapsibleNoiseSkip(undefined), false);
});

test('previousSemanticParagraph: 跳过噪声段，遇到横线则中断', () => {
  const list = [
    para({ id: '0', text: 'real' }),
    para({ id: '1', skipped: true, skipReason: 'watermark' }),
    para({ id: '2', text: 'cur' })
  ];
  assert.equal(previousSemanticParagraph(list, 2)?.id, '0');

  const withRule = [
    para({ id: '0', text: 'real' }),
    para({ id: '1', lineMarker: 'horizontal-rule' }),
    para({ id: '2', text: 'cur' })
  ];
  assert.equal(previousSemanticParagraph(withRule, 2), undefined);
  assert.equal(previousSemanticParagraph(list, 0), undefined);
});

test('getParagraphColumnIndex: 优先 columnIndex，其次 section，并限制在列数内', () => {
  assert.equal(getParagraphColumnIndex(para({ id: 'a', columnIndex: 1 }), 2), 1);
  assert.equal(getParagraphColumnIndex(para({ id: 'a', columnIndex: 5 }), 2), 1);
  assert.equal(getParagraphColumnIndex(para({ id: 'a', section: 'left' }), 2), 0);
  assert.equal(getParagraphColumnIndex(para({ id: 'a', section: 'right' }), 2), 1);
  assert.equal(getParagraphColumnIndex(para({ id: 'a', section: 'right' }), 1), 0);
  assert.equal(getParagraphColumnIndex(para({ id: 'a', section: 'full' }), 2), -1);
});

test('groupParagraphsIntoBlocks: 相邻同类合并，单栏/多栏交替切块', () => {
  const blocks = groupParagraphsIntoBlocks([
    para({ id: '1', section: 'full' }),
    para({ id: '2', section: 'full' }),
    para({ id: '3', section: 'left' }),
    para({ id: '4', section: 'right' }),
    para({ id: '5', section: 'full' })
  ], 2);
  assert.deepEqual(blocks.map(b => [b.type, b.paragraphs.map(p => p.id)]), [
    ['single', ['1', '2']],
    ['columns', ['3', '4']],
    ['single', ['5']]
  ]);
  assert.deepEqual(groupParagraphsIntoBlocks([], 2), []);
});

import {
  splitChineseSentences,
  splitTranslatedSentences,
  alignSentences,
  translationUnits,
  takeTranslationPrefix,
  mapSentenceIndexAcrossLanguages,
  paraClass
} from '../src/webviews/sidePanel/paragraphLayout.ts';

test('paraClass: 按角色与模式取样式；正文粗体追加 font-bold，标题不重复', () => {
  const body = para({ id: 'b', role: 'body', bold: true });
  assert.ok(paraClass(body, 'en').includes('font-bold'));
  assert.ok(paraClass(body, 'en').includes('indent-4'));
  assert.ok(paraClass(body, 'zh').includes('indent-8'));
  assert.ok(!paraClass(body, 'bi-zh').includes('indent'));
  const title = para({ id: 't', role: 'title', bold: true });
  assert.equal(paraClass(title, 'en').match(/font-bold/g)?.length, 1);
});

test('paraClass: 标题续行使用更小的下边距', () => {
  const prev = para({ id: 'a', text: 'Deep Learning for', role: 'heading' });
  const cur = para({ id: 'b', text: 'Medical Imaging', role: 'heading' });
  assert.ok(paraClass(cur, 'en', prev).includes('mb-1'));
  assert.ok(paraClass(cur, 'en').includes('mb-3'));
});

test('paraClass: 双语对照标题与正文保持左对齐，原文更淡、译文为主阅读色', () => {
  const title = para({ id: 't', role: 'title' });
  const body = para({ id: 'b', role: 'body' });
  for (const mode of ['bi-en', 'bi-zh'] as const) {
    for (const node of [title, body]) {
      const cls = paraClass(node, mode);
      assert.ok(cls.includes('text-left'), `${mode} ${node.role} 应左对齐`);
      assert.ok(!cls.includes('text-center'), `${mode} ${node.role} 不应居中`);
    }
  }
  // 原文略淡（/80），译文主阅读色（text-foreground）
  assert.ok(paraClass(body, 'bi-en').includes('text-secondary-foreground/80'));
  assert.ok(paraClass(body, 'bi-zh').includes('text-foreground'));
  // 双语块内垂直间距收紧
  assert.ok(paraClass(body, 'bi-en').includes('mb-1'));
  assert.ok(paraClass(title, 'bi-zh').includes('mb-1.5'));
});

test('splitChineseSentences: 中文句末标点后无空白也能断句，保留无标点尾句', () => {
  assert.deepEqual(splitChineseSentences('第一句。第二句！第三句？结尾'), ['第一句。', '第二句！', '第三句？', '结尾']);
  assert.deepEqual(splitChineseSentences('带空白。 下一句。'), ['带空白。 ', '下一句。']);
  assert.deepEqual(splitChineseSentences(''), []);
});

test('translationUnits: 每字符一个单元，占位符是原子单元', () => {
  assert.deepEqual(translationUnits('甲乙'), ['甲', '乙']);
  assert.deepEqual(translationUnits('研究表明[[CZNUM_1]]。'), ['研', '究', '表', '明', '[[CZNUM_1]]', '。']);
  assert.deepEqual(translationUnits(''), []);
  // 拼接还原
  const text = '前缀[[CZDOI_2]]后缀[[CZNUM_12]]尾巴';
  assert.equal(translationUnits(text).join(''), text);
});

test('takeTranslationPrefix: 字符级放出译文前缀', () => {
  const text = '第一句。第二句！';
  assert.equal(takeTranslationPrefix(text, 0), '');
  assert.equal(takeTranslationPrefix(text, 2), '第一');
  assert.equal(takeTranslationPrefix(text, 4), '第一句。');
  assert.equal(takeTranslationPrefix(text, 99), text);
  assert.equal(takeTranslationPrefix('', 3), '');
});

test('takeTranslationPrefix: 占位符整体放出，任何前缀都不出现半截 token', () => {
  const text = '研究表明[[CZNUM_1]]。另一发现[[CZDOI_2]]。';
  const units = translationUnits(text);
  for (let n = 0; n <= units.length; n++) {
    const prefix = takeTranslationPrefix(text, n);
    assert.equal((prefix.match(/\[\[/g) || []).length, (prefix.match(/\]\]/g) || []).length, `n=${n} 出现半截占位符`);
    assert.ok(!/\[\[CZ[A-Z]*_?\d*$/.test(prefix), `n=${n} 占位符被截断`);
  }
});

test('alignSentences: 句数一致时逐句对齐，否则整段挂到第一句', () => {
  const en = [{ id: 's1', text: 'A.' }, { id: 's2', text: 'B.' }];
  assert.deepEqual(alignSentences(en, '甲。乙。'), [{ id: 's1', text: '甲。' }, { id: 's2', text: '乙。' }]);
  assert.deepEqual(alignSentences(en, '只有一句。'), [{ id: 's1', text: '只有一句。' }]);
  assert.deepEqual(alignSentences(undefined, '译文'), [{ id: '', text: '译文' }]);
  assert.deepEqual(alignSentences(en, ''), []);
});

test('splitTranslatedSentences: 中文保留旧行为，西文按空白与句末标点断句', () => {
  assert.deepEqual(splitTranslatedSentences('甲。乙。', 'zh-CN'), ['甲。', '乙。']);
  assert.deepEqual(splitTranslatedSentences('First. Second!', 'en'), ['First. ', 'Second!']);
  assert.deepEqual(splitTranslatedSentences('Première phrase. Deuxième !', 'fr'), ['Première phrase. ', 'Deuxième !']);
  assert.deepEqual(splitTranslatedSentences('첫 문장. 둘째 문장.', 'ko'), ['첫 문장. ', '둘째 문장.']);
});

test('splitTranslatedSentences: 保护小数、缩写、引用与占位符', () => {
  const sents = splitTranslatedSentences(
    'Guarnerio et al. found 3.14 fold [12]. See Fig. 2a for [[CZNUM_1]] details. Done.',
    'en'
  );
  assert.equal(sents.length, 3);
  assert.match(sents[0], /et al\. found 3\.14 fold \[12\]\./);
  assert.match(sents[1], /Fig\. 2a for \[\[CZNUM_1\]\] details\./);
  assert.match(sents[2], /Done\./);
});

test('alignSentences: 非中文目标语言逐句对齐，句数不一致时保守整段回退', () => {
  const en = [{ id: 's1', text: 'A.' }, { id: 's2', text: 'B.' }];
  assert.deepEqual(
    alignSentences(en, 'Erster Satz. Zweiter Satz.', 'de'),
    [{ id: 's1', text: 'Erster Satz. ' }, { id: 's2', text: 'Zweiter Satz.' }]
  );
  assert.deepEqual(
    alignSentences(en, 'Only one sentence.', 'en'),
    [{ id: 's1', text: 'Only one sentence.' }]
  );
  assert.deepEqual(
    alignSentences(en, 'Primera frase. Segunda frase. Tercera frase.', 'es'),
    [{ id: 's1', text: 'Primera frase. Segunda frase. Tercera frase.' }]
  );
});

test('findMissingTranslatableParagraphs: 筛选可翻译且尚无有效译文的段落', () => {
  const list: AnnotatedPara[] = [
    para({ id: 'p1', text: 'First paragraph.' }),
    para({ id: 'p2', text: 'Second paragraph.' }),
    para({ id: 'skip', text: 'Watermark', skipped: true }),
    para({ id: 'rule', text: '', lineMarker: 'horizontal-rule' }),
    para({ id: 'blank', text: '   \n  ' }),
    para({ id: 'p3', text: 'Third paragraph.' })
  ];
  // 全未译：过滤 skipped / horizontal-rule / 空白，返回所有可翻译段
  assert.deepEqual(
    findMissingTranslatableParagraphs(list, undefined).map(p => p.id),
    ['p1', 'p2', 'p3']
  );
  assert.deepEqual(
    findMissingTranslatableParagraphs(list, {}).map(p => p.id),
    ['p1', 'p2', 'p3']
  );
  // 部分已译 + 纯空白译文仍视为缺失
  assert.deepEqual(
    findMissingTranslatableParagraphs(list, { p1: '第一段', p2: '   ', p3: '\n' }).map(p => p.id),
    ['p2', 'p3']
  );
  // 全部已译
  assert.deepEqual(
    findMissingTranslatableParagraphs(list, { p1: '甲', p2: '乙', p3: '丙' }),
    []
  );
  // 空列表
  assert.deepEqual(findMissingTranslatableParagraphs([], undefined), []);
});

test('mapSentenceIndexAcrossLanguages: 句数一致时 1:1 映射，句数不等时按字符比例区间映射', () => {
  // 1:1 精确映射
  assert.deepEqual(
    mapSentenceIndexAcrossLanguages(1, ['First.', 'Second.', 'Third.'], ['第一句。', '第二句。', '第三句。']),
    [1]
  );
  // 2 句英文合并为 1 句中文
  assert.deepEqual(
    mapSentenceIndexAcrossLanguages(0, ['First sentence.', 'Second sentence.'], ['合并成一句中文。']),
    [0]
  );
  // 1 句长英文拆为 2 句中文
  assert.deepEqual(
    mapSentenceIndexAcrossLanguages(0, ['Long sentence split into two.'], ['前半句。', '后半句。']),
    [0, 1]
  );
  // 越界与空输入保护
  assert.deepEqual(mapSentenceIndexAcrossLanguages(-1, ['A.'], ['甲。']), []);
  assert.deepEqual(mapSentenceIndexAcrossLanguages(2, ['A.'], ['甲。']), []);
  assert.deepEqual(mapSentenceIndexAcrossLanguages(0, [], ['甲。']), []);
});
