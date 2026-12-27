import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { useStore } from '../src/webviews/sidePanel/store.ts';
import { scrollToReadingAnchor } from '../src/webviews/readingScroll.ts';
import { buildTextLayer } from '../src/webviews/pdfViewer/textLayer.ts';
import { splitIntoSentences } from '../src/webviews/pdfViewer/textRules.ts';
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

test('splitTranslatedSentences: 句尾小写词后的单字母面板编号正常断句，保留人名首字母', () => {
  const sents = splitTranslatedSentences(
    'Please see Fig. S4 J for a magnified view of E. Scale bar = 50 μm. S.-S. Wang and A. B. Smith reported panel B. Next.',
    'en'
  );
  assert.equal(sents.length, 4);
  assert.match(sents[0], /view of E\.\s*$/);
  assert.match(sents[1], /^Scale bar = 50 μm\.\s*$/);
  assert.match(sents[2], /S\.-S\. Wang and A\. B\. Smith reported panel B\.\s*$/);
  assert.match(sents[3], /^Next\.$/);
});

test('splitTranslatedSentences: 中文图注分句保留图号和 HTML 占位符的段落索引', () => {
  assert.deepEqual(splitTranslatedSentences('[[CZFIG_0]]显示细胞分布。红色表示[[CZHTML_1]]阳性细胞。', 'zh-CN'), [
    '[[CZFIG_0]]显示细胞分布。',
    '红色表示[[CZHTML_1]]阳性细胞。'
  ]);
});

test('作者行跳过翻译，但精读和侧栏三种模式均在过滤噪声前保留原文', () => {
  const authors = para({ id: 'a', text: 'Ada Lovelace', blockType: 'authors', skipped: true, skipReason: 'header-or-authors' });
  assert.equal(isCollapsibleNoiseSkip(authors), true);
  assert.deepEqual(findMissingTranslatableParagraphs([authors], {}), []);

  const reflow = readFileSync(new URL('../src/webviews/pdfViewer/reflowView.ts', import.meta.url), 'utf8');
  assert.match(reflow, /if \(p\.blockType === 'authors' && p\.text && p\.text\.trim\(\)\) return true;\s*if \(p\.skipped\) return false;/);
  const tab = readFileSync(new URL('../src/webviews/sidePanel/components/TranslationTab.tsx', import.meta.url), 'utf8');
  for (const mode of ['Original', 'Translated', 'Bilingual']) {
    const start = tab.indexOf(`const render${mode}ParagraphNode =`);
    const skip = tab.indexOf('if (para.skipped && isCollapsibleNoiseSkip(para))', start);
    assert.ok(start >= 0 && skip > start);
    assert.match(tab.slice(start, skip), /para\.blockType === 'authors' && para\.text\.trim\(\)[\s\S]*?renderEnglishParagraph\(para\)/);
  }
});

test('renderChineseParagraph: 含占位符的译文先分句，再在联动 span 内渲染', () => {
  const source = readFileSync(new URL('../src/webviews/sidePanel/components/TranslationTab.tsx', import.meta.url), 'utf8');
  const start = source.indexOf('const renderChineseParagraph =');
  const split = source.indexOf('splitTranslatedSentences(translation, targetLanguage)', start);
  const fallback = source.indexOf('const aligned = alignSentences', split);
  assert.ok(start >= 0 && split > start && fallback > split);
  assert.doesNotMatch(source.slice(start, split), /hasPlaceholders|renderTextWithPlaceholders/);
  const body = source.slice(split, fallback);
  assert.match(body, /renderTextWithPlaceholders\(sentText, para, bibliography, t\)/);
  assert.match(body, /data-sentence-index=\{idx\}[\s\S]*?decoration-wavy[\s\S]*?\{renderSentenceText\(sentText\)\}\s*<\/span>/);
  assert.match(source.slice(fallback), /\{renderSentenceText\(sent\.text\)\}/);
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

test('mapSentenceIndexAcrossLanguages: 句数一致时 1:1 映射，句数不等时按目标句覆盖率映射', () => {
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
    mapSentenceIndexAcrossLanguages(0, ['scRNA-seq identified markers We aimed to identify fibroblasts.'], ['单细胞测序发现了标记。', '我们旨在鉴定成纤维细胞。']),
    [0, 1]
  );
  // 越界与空输入保护
  assert.deepEqual(mapSentenceIndexAcrossLanguages(-1, ['A.'], ['甲。']), []);
  assert.deepEqual(mapSentenceIndexAcrossLanguages(2, ['A.'], ['甲。']), []);
  assert.deepEqual(mapSentenceIndexAcrossLanguages(0, [], ['甲。']), []);
});

test('中英文分句保留闭合符号、缩写、小数和占位符', () => {
  const parts = [
    '“信号增强！”', '（结果可重复。）', '「是否显著？」', '『显著。』', '(对照组。)',
    '见 Dr. A. Li et al. 的 Fig. S4 J，e.g. No. 3 vs. No. 4，i.e. 3.14 倍，P < 0.05. ',
    'Group [[CZNUM_1]]? ', '(Yes!) ', '"Confirmed." ', '结束。'
  ];
  for (const split of [splitChineseSentences, splitIntoSentences]) {
    assert.deepEqual(split(parts.join('')), parts);
  }
});

test('12 句生物医学图注逐句对应，合并一句后按覆盖率双向映射', () => {
  const en = [
    'Figure 4 | Treatment reduces tumor vascularity.',
    '(A) Representative CD31 staining of tumor sections.',
    'Scale bar = 200 μm.',
    '(B) Vessel density was measured in five fields per tumor.',
    '(See Fig. S4 J for the segmentation procedure.)',
    '(C) Red dots indicate individual mice.',
    'Black lines indicate group means.',
    'Each group contained six mice.',
    'Data are shown as mean ± SD.',
    'Groups were compared using a two-sided t test.',
    'Asterisks indicate P < 0.05.',
    'Results were replicated in three independent experiments.'
  ];
  const zh = [
    '图 4 治疗降低肿瘤血管密度。', '（A）肿瘤切片的代表性 CD31 染色。', '比例尺 = 200 μm。',
    '（B）每个肿瘤选取五个视野测量血管密度。', '（分割方法见 Fig. S4 J。）',
    '（C）每个红点代表一只小鼠。', '黑线表示组均值。', '每组六只小鼠。',
    '数据以均值 ± SD 表示。', '组间采用双侧 t 检验。', '星号表示 P < 0.05。', '三次独立实验均重复得到上述结果。'
  ];
  const source = splitIntoSentences(en.join(' '));
  const target = splitChineseSentences(zh.join(''));
  assert.deepEqual(source.map(s => s.trim()), en);
  assert.deepEqual(target, zh);
  source.forEach((_, i) => assert.deepEqual(mapSentenceIndexAcrossLanguages(i, source, target), [i]));

  const merged = splitChineseSentences(zh.join('').replace('小鼠。黑线', '小鼠，黑线'));
  assert.equal(merged.length, 11);
  assert.deepEqual(mapSentenceIndexAcrossLanguages(1, source, merged), [1]);
  assert.deepEqual(mapSentenceIndexAcrossLanguages(2, merged, source), [2]);
  // 强锚点锁定 Fig. S4 J (4↔4) 与 P < 0.05 (10↔9) 后，合并句精准对应 [5, 6]，不再误扩到第 7 句。
  assert.deepEqual(mapSentenceIndexAcrossLanguages(5, merged, source), [5, 6]);
});

test('12↔11 句图注只覆盖比例尺句的 10% 时不扩散到第三句', () => {
  const en = Array.from({ length: 12 }, (_, i) => ('Panel ' + i).padEnd(19, 'x') + '.');
  en[2] = 'Scale bar = 200 μm.';
  const zh = ['图'.repeat(41) + '。', '尺'.repeat(en[2].length - 3) + '。', ...Array(9).fill('图'.repeat(19) + '。')];
  assert.deepEqual(mapSentenceIndexAcrossLanguages(0, zh, en), [0, 1]);
  assert.deepEqual(mapSentenceIndexAcrossLanguages(2, en, zh), [1]);
});

test('覆盖率含 35% 边界，无达标句时取重叠最长的一句', () => {
  const target = ['甲'.repeat(20), '乙'.repeat(20)];
  assert.deepEqual(mapSentenceIndexAcrossLanguages(0, ['a'.repeat(27), 'b', 'c'.repeat(12)], target), [0, 1]);
  assert.deepEqual(mapSentenceIndexAcrossLanguages(1, ['a'.repeat(18), 'b'.repeat(5), 'c'.repeat(17)], target), [1]);
});

test('强锚点单调锁定：尾部缺标点合并两句时，前段句子和含 Fig./引文句仍精准 1:1 对应', () => {
  const en = [
    'We aimed to identify markers that would allow the specific and inducible fate mapping of hepatic fibroblasts.',
    'To this end, we compared the single-cell transcriptomes of all liver cell types.',
    'We chose scRNA-seq datasets from Wang et al. (2021) that included most liver cell types except for VSMCs and Dobie et al. (2019) that included HSCs, fibroblasts, and VSMCs (Fig. S1 A).',
    'These datasets were combined to ensure a complete representation of all liver cell types for our analyses, and all samples originated from normal liver conditions.',
    't-Distributed stochastic neighbor embedding (t-SNE) analysis identified eight main cell clusters (Fig. 1 A).',
    'Based on the expression patterns of known cell type-specific marker genes (Fig. 1 B) and the top 100 differentially expressed genes (Fig. S1 B), we defined these cell types as HSCs and cholangiocytes (Sox9+ Among known fibroblast markers, Entpd2, but not Thy1, showed robust expression (Fig. 1, C and D).'
  ];
  const zh = [
    '我们旨在鉴定能够实现肝成纤维细胞特异性和诱导性命运图谱的标记物。',
    '为此，我们比较了所有肝细胞类型的单细胞转录组。',
    '我们选择了来自 Wang et al. (2021) 的scRNA-seq数据集（包含除VSMCs外的大多数肝细胞类型）和来自 Dobie et al. (2019) 的数据集（包含HSCs、成纤维细胞和VSMCs）（Fig. S1 A）。',
    '这些数据集被合并以确保我们的分析中所有肝细胞类型得到完整代表，且所有样本均来源于正常肝脏条件。',
    't-分布随机邻域嵌入（t-SNE）分析鉴定了八个主要细胞簇（Fig. 1 A）。',
    '基于已知细胞类型特异性标记基因的表达模式（Fig. 1 B）和前100个差异表达基因（Fig. S1 B），我们将这些细胞类型定义为HSCs和胆管细胞（Sox9+）。',
    '在已知的成纤维细胞标记物中，Entpd2（而非Thy1）表现出稳健表达（Fig. 1, C and D）。'
  ];

  // 正向 EN → ZH：前 5 句全部精确 1:1，不再偏移到下一句
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(mapSentenceIndexAcrossLanguages(i, en, zh), [i], `EN[${i}] 映射偏移`);
  }
  // 反向 ZH → EN：前 5 句同样精确 1:1
  for (let j = 0; j < 5; j++) {
    assert.deepEqual(mapSentenceIndexAcrossLanguages(j, zh, en), [j], `ZH[${j}] 反向映射偏移`);
  }
});

test('滚动请求保留句子 0，重复请求更新 token，长锚点靠顶部对齐', () => {
  const { requestParagraphScroll } = useStore.getState();
  requestParagraphScroll('p', 0);
  const first = useStore.getState().paragraphScrollRequest!;
  assert.equal(first.id, 'p');
  assert.equal(first.sentenceIndex, 0);
  requestParagraphScroll('p');
  const second = useStore.getState().paragraphScrollRequest!;
  assert.ok(second.token > first.token);
  assert.equal(second.sentenceIndex, undefined);
  for (const height of [24, 300, 301, 1200]) {
    const calls: ScrollIntoViewOptions[] = [];
    const target = {
      getBoundingClientRect: () => ({ height }),
      scrollIntoView: (options: ScrollIntoViewOptions) => { calls.push(options); }
    };
    scrollToReadingAnchor(target as Element, { clientHeight: 500 } as Element);
    assert.deepEqual(calls, [{ behavior: 'smooth', block: height > 300 ? 'start' : 'nearest' }]);
  }
});

test('粗体 scRNA-seq 小标题与紧随的常规正文分段', () => {
  const heading = 'scRNA-seq identified Cd34, Dpt, and Acta2 as markers for hepatic fibroblasts';
  const body = 'We aimed to identify the markers of hepatic fibroblasts in the liver using single-cell sequencing.';
  const items = [heading, body].map((str, i) => ({
    str, fontName: i ? 'Regular' : 'Bold', height: 10, width: 420,
    transform: [10, 0, 0, 10, 50, 220 + i * 12], hasEOL: true
  }));
  const viewport = { width: 550, height: 800, scale: 1, transform: [1, 0, 0, 1, 0, 0] };
  const globals = globalThis as any;
  const { document, pdfjsLib } = globals;
  try {
    globals.pdfjsLib = { Util: { transform: (_a: number[], b: number[]) => b } };
    globals.document = { createElement: () => ({ dataset: {}, style: {} }) };
    for (const hasStructure of [false, true]) {
      const content = { items, hasStructure, horizontalRules: [], paragraphBoundaries: [{ start: 0, end: 2, role: 'p' as const }] };
      const { paragraphs } = buildTextLayer({ appendChild() {} } as HTMLElement, content, viewport);
      assert.deepEqual(paragraphs.map(p => p.text), [heading, body]);
    }
  } finally {
    Object.assign(globals, { document, pdfjsLib });
  }
});

test('首页连续粗体摘要保留 ICC 和小写续行，与作者和 Introduction 分开', () => {
  const lines = [
    'Liver fibrosis and cancer progression',
    'Alice Lee, Bob Jones, and Carol Chen',
    'Hepatic fibroblasts have distinct functions in different regions of the liver.',
    'We found that hepatic fibroblasts in the injured liver accelerated the progression of',
    'ICC. Dpt-CreER lineage tracing showed that in this model Dpt+ cells',
    'generated ~15% of the activated fibroblasts in the liver.',
    'Introduction',
    'The liver contains several populations of fibroblasts.'
  ];
  const items = lines.map((str, i) => ({
    str, fontName: i === 1 || i === 7 ? 'Regular' : 'Bold',
    height: i === 0 ? 18 : 10, width: i === 6 ? 70 : 430,
    transform: [10, 0, 0, 10, 50, [90, 118, 144, 156, 168, 180, 193, 207][i]], hasEOL: true
  }));
  const viewport = { width: 550, height: 800, scale: 1, transform: [1, 0, 0, 1, 0, 0] };
  const globals = globalThis as any;
  const { document, pdfjsLib } = globals;
  try {
    globals.pdfjsLib = { Util: { transform: (_a: number[], b: number[]) => b } };
    globals.document = { createElement: () => ({ dataset: {}, style: {} }) };
    const { paragraphs } = buildTextLayer({ appendChild() {} } as HTMLElement,
      { items, hasStructure: false, horizontalRules: [] }, viewport, { pageNumber: 1 });
    assert.deepEqual(paragraphs.map(p => p.text), [lines[0], lines[1], lines.slice(2, 6).join(' '), lines[6], lines[7]]);
    assert.equal(paragraphs[2].blockType, 'body');
  } finally {
    Object.assign(globals, { document, pdfjsLib });
  }
});
