import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DocumentSessionStore,
  hasPageParagraphsChanged,
  isExportRequestValid,
  matchesSessionPageParagraphs,
  matchesSessionPageRequest,
  mergePageTextWithPreservedTranslations,
} from '../src/services/documentSessionStore.ts';
import {
  protectMathAndCitations,
  protectTextWithPlaceholders,
} from '../src/webviews/sidePanel/textProcessing.ts';

test('getOrCreate 初始化独立空会话，且数组引用互不共享', () => {
  const store = new DocumentSessionStore();
  const a = store.getOrCreate('file:///a.pdf');
  const b = store.getOrCreate('file:///b.pdf');

  assert.equal(a.lastPageText, null);
  assert.equal(a.lastJournalInfo, null);
  assert.deepEqual(a.lastBibliography, []);
  assert.equal(a.exportConfig, null);
  assert.equal(a.exportRequestId, null);
  assert.equal(a.lastExportRequestId, null);
  assert.equal(a.pendingExport, null);
  assert.equal(a.fingerprint, undefined);
  assert.equal(a.pageTranslateRunId, 0);

  a.lastBibliography.push({ key: '1', text: 'Ref A', pageNumber: 10 });
  assert.equal(b.lastBibliography.length, 0);
});

test('get 与 isCurrentRun 不隐式创建会话桶', () => {
  const store = new DocumentSessionStore();
  assert.equal(store.get('file:///missing.pdf'), undefined);
  assert.equal(store.isCurrentRun('file:///missing.pdf', 0), false);
  assert.equal(store.get('file:///missing.pdf'), undefined);
});

test('多文档切换与 isActive 判定隔离准确', () => {
  const store = new DocumentSessionStore();
  const uriA = 'file:///papers/a.pdf';
  const uriB = 'file:///papers/b.pdf';

  assert.equal(store.getActivePdf(), undefined);
  assert.equal(store.isActive(uriA), false);

  store.setActivePdf(uriA);
  assert.equal(store.getActivePdf(), uriA);
  assert.equal(store.isActive(uriA), true);
  assert.equal(store.isActive(uriB), false);

  store.setActivePdf(uriB);
  assert.equal(store.getActivePdf(), uriB);
  assert.equal(store.isActive(uriA), false);
  assert.equal(store.isActive(uriB), true);

  store.setActivePdf(undefined);
  assert.equal(store.getActivePdf(), undefined);
  assert.equal(store.isActive(uriB), false);
});

test('切换到 B 后拒绝 A 延迟到达的同页同 ID 翻译请求，允许 B 的段落子集', () => {
  const store = new DocumentSessionStore();
  store.setActivePdf('file:///a.pdf');
  const delayed = [{ id: 'p1', text: 'Doc A' }];
  store.getOrCreate('file:///a.pdf').lastPageText = {
    pageNumber: 2, columnsCount: 1, paragraphs: delayed,
  };
  store.setActivePdf('file:///b.pdf');
  const active = store.getOrCreate('file:///b.pdf');
  const current = [{ id: 'p1', text: 'Doc B' }];
  assert.equal(matchesSessionPageParagraphs(active.lastPageText, 2, current), false);
  active.lastPageText = {
    pageNumber: 2, columnsCount: 1, paragraphs: [...current, { id: 'p2', text: 'More' }],
  };
  const page = active.lastPageText;
  assert.equal(matchesSessionPageParagraphs(page, 2, delayed), false);
  assert.equal(matchesSessionPageParagraphs(page, 2, current), true);
  assert.equal(matchesSessionPageParagraphs(page, 3, current), false);
  assert.equal(matchesSessionPageParagraphs(page, 2, []), false);
  assert.equal(matchesSessionPageParagraphs(page, 2, [...current, { id: 'p3', text: 'More' }]), false);
});

test('不同文档的 pageTranslateRunId 独立递增与过期校验', () => {
  const store = new DocumentSessionStore();
  const uriA = 'file:///a.pdf';
  const uriB = 'file:///b.pdf';

  const runA1 = store.nextRunId(uriA);
  const runB1 = store.nextRunId(uriB);
  assert.equal(runA1, 1);
  assert.equal(runB1, 1);
  assert.equal(store.isCurrentRun(uriA, runA1), true);
  assert.equal(store.isCurrentRun(uriB, runB1), true);

  const runA2 = store.nextRunId(uriA);
  assert.equal(runA2, 2);
  assert.equal(store.isCurrentRun(uriA, runA1), false);
  assert.equal(store.isCurrentRun(uriA, runA2), true);
  // 文档 A 的运行号递增不影响文档 B
  assert.equal(store.isCurrentRun(uriB, runB1), true);
});

test('remove 释放会话且重开后新桶引用不同，防止旧回调碰撞运行号', () => {
  const store = new DocumentSessionStore();
  const uri = 'file:///reopen.pdf';

  store.setActivePdf(uri);
  const oldSession = store.getOrCreate(uri);
  const oldRunId = store.nextRunId(uri);
  oldSession.lastJournalInfo = { name: 'Old Journal' };
  oldSession.exportConfig = { untranslatedPolicy: 'english', format: 'markdown' };
  oldSession.exportRequestId = 7;

  store.remove(uri);
  assert.equal(store.get(uri), undefined);
  assert.equal(store.getActivePdf(), undefined);
  assert.equal(store.isCurrentRun(uri, oldRunId), false);

  const newSession = store.getOrCreate(uri);
  assert.notEqual(newSession, oldSession);
  assert.equal(newSession.lastJournalInfo, null);
  assert.equal(newSession.exportConfig, null);
  assert.equal(newSession.exportRequestId, null);
  const newRunId = store.nextRunId(uri);
  assert.equal(newRunId, 1);
  assert.notEqual(store.get(uri), oldSession);
});

test('会话字段读写在 A/B 间互不污染', () => {
  const store = new DocumentSessionStore();
  const uriA = 'file:///a.pdf';
  const uriB = 'file:///b.pdf';

  const a = store.getOrCreate(uriA);
  const b = store.getOrCreate(uriB);

  a.lastPageText = {
    pageNumber: 2,
    columnsCount: 2,
    paragraphs: [{ id: 'p1', text: 'Doc A' }],
    translations: [{ id: 'p1', translatedText: '文档 A' }],
  };
  a.lastJournalInfo = { name: 'Nature' };
  a.fingerprint = 'fp-a';
  a.exportConfig = { untranslatedPolicy: 'translate', format: 'bilingual', documentName: 'a.pdf' };
  a.exportRequestId = 1;

  b.lastPageText = {
    pageNumber: 2,
    columnsCount: 1,
    paragraphs: [{ id: 'p1', text: 'Doc B' }],
    translations: [{ id: 'p1', translatedText: '文档 B' }],
  };
  b.lastJournalInfo = { name: 'Science' };
  b.fingerprint = 'fp-b';

  assert.equal(store.get(uriA)?.lastJournalInfo?.name, 'Nature');
  assert.equal(store.get(uriB)?.lastJournalInfo?.name, 'Science');
  assert.equal(store.get(uriA)?.lastPageText?.translations?.[0]?.translatedText, '文档 A');
  assert.equal(store.get(uriB)?.lastPageText?.translations?.[0]?.translatedText, '文档 B');
  assert.equal(store.get(uriA)?.exportRequestId, 1);
  assert.equal(store.get(uriB)?.exportRequestId, null);
  assert.equal(store.get(uriA)?.fingerprint, 'fp-a');
  assert.equal(store.get(uriB)?.fingerprint, 'fp-b');
});

test('关闭最后一个活跃文档：先切空态再 remove，pendingExport 随会话释放', () => {
  const store = new DocumentSessionStore();
  const uri = 'file:///last.pdf';
  const events: string[] = [];

  const session = store.getOrCreate(uri);
  assert.equal(session.pendingExport, null);
  session.lastExportRequestId = 1;
  session.pendingExport = { requestId: 1, content: '<!-- Page 1 -->\n\nExported' };
  store.setActivePdf(uri);

  // 模拟 PdfEditorProvider.onDidDispose：先切换活跃文档（触发 syncDocumentState(undefined)），再 remove
  const prevUri = store.getActivePdf();
  const nextUri: string | undefined = undefined;
  if (prevUri !== nextUri) {
    events.push(`sync:${nextUri ?? 'empty'}`);
    store.setActivePdf(nextUri);
  }
  store.remove(uri);
  events.push(`remove:${uri}`);

  assert.deepEqual(events, ['sync:empty', `remove:${uri}`]);
  assert.equal(store.getActivePdf(), undefined);
  assert.equal(store.get(uri), undefined);
  assert.equal(store.getOrCreate(uri).pendingExport, null);
  assert.equal(store.getOrCreate(uri).lastExportRequestId, null);
});

test('hasPageParagraphsChanged 检测翻页、段落数量、ID 与原文变化并使旧 runId 失效', () => {
  const store = new DocumentSessionStore();
  const uri = 'file:///reparse.pdf';
  const session = store.getOrCreate(uri);

  const prev = {
    pageNumber: 3,
    columnsCount: 2,
    paragraphs: [
      { id: 'p1', text: 'First paragraph.' },
      { id: 'p2', text: 'Second paragraph.' },
    ],
  };
  session.lastPageText = prev;
  const runId = store.nextRunId(uri);
  assert.equal(store.isCurrentRun(uri, runId), true);

  // 同页段落完全一致：不失效
  const identical = {
    pageNumber: 3,
    columnsCount: 2,
    paragraphs: [
      { id: 'p1', text: 'First paragraph.' },
      { id: 'p2', text: 'Second paragraph.' },
    ],
  };
  assert.equal(hasPageParagraphsChanged(prev, identical), false);
  if (hasPageParagraphsChanged(prev, identical)) {
    store.nextRunId(uri);
  }
  assert.equal(store.isCurrentRun(uri, runId), true);

  // 页码变化：true
  assert.equal(hasPageParagraphsChanged(prev, { ...identical, pageNumber: 4 }), true);

  // 段落数量变化：true
  assert.equal(
    hasPageParagraphsChanged(prev, { pageNumber: 3, paragraphs: [prev.paragraphs[0]] }),
    true
  );

  // 段落 ID 变化：true
  assert.equal(
    hasPageParagraphsChanged(prev, {
      pageNumber: 3,
      paragraphs: [
        { id: 'p1', text: 'First paragraph.' },
        { id: 'p2-rebuilt', text: 'Second paragraph.' },
      ],
    }),
    true
  );

  // 同页段落 ID 不变但原文变化：true 并使旧 runId 失效
  const textChanged = {
    pageNumber: 3,
    paragraphs: [
      { id: 'p1', text: 'First paragraph.' },
      { id: 'p2', text: 'Second paragraph updated.' },
    ],
  };
  assert.equal(hasPageParagraphsChanged(prev, textChanged), true);
  if (hasPageParagraphsChanged(prev, textChanged)) {
    store.nextRunId(uri);
  }
  assert.equal(store.isCurrentRun(uri, runId), false);
});

test('连续导出覆盖 lastExportRequestId 并废弃旧 pendingExport', () => {
  const store = new DocumentSessionStore();
  const uri = 'file:///export-seq.pdf';
  const session = store.getOrCreate(uri);

  // 第一次导出发起并产生待展示结果
  session.exportConfig = { untranslatedPolicy: 'english', format: 'markdown' };
  session.exportRequestId = 1;
  session.lastExportRequestId = 1;
  session.pendingExport = { requestId: 1, content: 'Old export content' };

  const canDisplay = (requestId: number): boolean => {
    const current = store.get(uri);
    return current === session && current.lastExportRequestId === requestId;
  };
  assert.equal(canDisplay(1), true);

  // 第二次导出发起：覆盖 lastExportRequestId 并清空旧 pendingExport
  session.exportConfig = { untranslatedPolicy: 'translate', format: 'bilingual' };
  session.exportRequestId = 2;
  session.lastExportRequestId = 2;
  session.pendingExport = null;

  assert.equal(session.pendingExport, null);
  assert.equal(session.lastExportRequestId, 2);
  // 旧导出结果不得再展示或回写 pendingExport
  assert.equal(canDisplay(1), false);
  assert.equal(canDisplay(2), true);
});

test('导出 requestId 缺失、过期与同文档连续导出校验', () => {
  const store = new DocumentSessionStore();
  const uri = 'file:///export.pdf';
  const session = store.getOrCreate(uri);

  assert.equal(isExportRequestValid(undefined, 1), false);
  assert.equal(isExportRequestValid(session, 1), false);

  // 第一次导出任务 (requestId = 1)
  session.exportConfig = { untranslatedPolicy: 'english', format: 'markdown' };
  session.exportRequestId = 1;

  // 缺失 requestId 不得消费任务配置
  assert.equal(isExportRequestValid(session, undefined), false);
  // 过期/错误 requestId 不得消费任务配置
  assert.equal(isExportRequestValid(session, 0), false);
  assert.equal(isExportRequestValid(session, 99), false);
  assert.equal(isExportRequestValid(session, 1), true);

  // 同文档连续发起第二次导出 (requestId = 2) 覆盖旧任务
  session.exportConfig = { untranslatedPolicy: 'translate', format: 'bilingual' };
  session.exportRequestId = 2;

  // 旧任务响应到达不得消费新任务配置
  assert.equal(isExportRequestValid(session, 1), false);
  assert.equal(session.exportConfig.format, 'bilingual');
  assert.equal(isExportRequestValid(session, 2), true);

  // 配置已取走，编译期间也拒绝重复响应
  session.exportConfig = null;
  assert.equal(isExportRequestValid(session, 2), false);
  session.exportConfig = { untranslatedPolicy: 'english', format: 'markdown' };
  session.exportRequestId = null;
  assert.equal(isExportRequestValid(session, 2), false);
});

const translatedPage = {
  pageNumber: 1,
  columnsCount: 1,
  paragraphs: [{ id: 'a', text: 'First' }, { id: 'b', text: 'Second' }],
  translations: [{ id: 'a', translatedText: '一' }, { id: 'b', translatedText: '二' }],
};

test('同页部分译文回传时保留未覆盖段落，新译文覆盖同 ID 旧译文', () => {
  const next = { ...translatedPage, translations: [{ id: 'b', translatedText: '第二' }] };
  const merged = mergePageTextWithPreservedTranslations(translatedPage, next);
  assert.deepEqual(merged.translations, [translatedPage.translations[0], next.translations[0]]);
  assert.equal(translatedPage.translations[1].translatedText, '二');
  assert.equal(next.translations.length, 1);
});

test('同页重绘丢弃原文变化和已移除段落的旧译文', () => {
  const next = {
    ...translatedPage,
    paragraphs: [{ id: 'a', text: 'First ' }, { id: 'c', text: 'Second' }],
    translations: [{ id: 'c', translatedText: '新译文' }],
  };
  assert.deepEqual(mergePageTextWithPreservedTranslations(translatedPage, next), next);
});

test('无回传译文时仅同页恢复历史译文，首次加载和翻页保持空态', () => {
  const next = { ...translatedPage, translations: undefined };
  assert.deepEqual(mergePageTextWithPreservedTranslations(translatedPage, next), translatedPage);
  assert.deepEqual(mergePageTextWithPreservedTranslations(null, next), next);
  const other = { ...next, pageNumber: 2, translations: [] };
  assert.deepEqual(mergePageTextWithPreservedTranslations(translatedPage, other), other);
});

test('matchesSessionPageParagraphs 兼容 protectTextWithPlaceholders 占位符替换文本', () => {
  const original = 'Approximately ~25% of Cd34+ cells matched previous reports [1].';
  const protectedText = protectTextWithPlaceholders(original);
  const page = {
    pageNumber: 1,
    columnsCount: 1,
    paragraphs: [{ id: 'p1', text: original }],
  };

  assert.equal(matchesSessionPageParagraphs(page, 1, [{ id: 'p1', text: original }]), true);
  assert.equal(matchesSessionPageParagraphs(page, 1, [{ id: 'p1', text: protectedText }]), true);
});

test('matchesSessionPageParagraphs 兼容 protectMathAndCitations 占位符替换文本', () => {
  const original = 'Given $E = mc^2$ and x<sup>2</sup> as shown in [1-3].';
  const { protectedText } = protectMathAndCitations(original);
  const page = {
    pageNumber: 2,
    columnsCount: 1,
    paragraphs: [{ id: 'm1', text: original }],
  };

  assert.equal(matchesSessionPageParagraphs(page, 2, [{ id: 'm1', text: original }]), true);
  assert.equal(matchesSessionPageParagraphs(page, 2, [{ id: 'm1', text: protectedText }]), true);
});

test('跨文档同页码同 ID 原文不同的占位符替换文本返回 false', () => {
  const docAOriginal = 'Alpha result ~25% in cohort A [1].';
  const docBOriginal = 'Beta result ~40% in cohort B [2].';
  const docBPage = {
    pageNumber: 1,
    columnsCount: 1,
    paragraphs: [{ id: 'p1', text: docBOriginal }],
  };

  assert.equal(
    matchesSessionPageParagraphs(docBPage, 1, [
      { id: 'p1', text: protectTextWithPlaceholders(docAOriginal) },
    ]),
    false
  );
  assert.equal(
    matchesSessionPageParagraphs(docBPage, 1, [
      { id: 'p1', text: protectMathAndCitations(docAOriginal).protectedText },
    ]),
    false
  );
});

test('跨文档占位符碰撞：正文相同仅引用或公式不同时必须校验来源 pdfUri', () => {
  const uriA = 'file:///papers/doc-a.pdf';
  const uriB = 'file:///papers/doc-b.pdf';

  // 引用碰撞场景：两篇文档均变为 "Previous studies [[CZNUM_0]]." / "Previous studies [[CZCITATION_0]]."
  const citationDocA = 'Previous studies [1].';
  const citationDocB = 'Previous studies [2].';
  const citationPageB = {
    pageNumber: 1,
    columnsCount: 1,
    paragraphs: [{ id: 'p1', text: citationDocB }],
  };

  const docAPlaceholderCit = protectTextWithPlaceholders(citationDocA);
  const docAMathCit = protectMathAndCitations(citationDocA).protectedText;
  assert.equal(docAPlaceholderCit, protectTextWithPlaceholders(citationDocB));
  assert.equal(docAMathCit, protectMathAndCitations(citationDocB).protectedText);

  assert.equal(
    matchesSessionPageRequest(uriB, uriA, citationPageB, 1, [
      { id: 'p1', text: docAPlaceholderCit },
    ]),
    false
  );
  assert.equal(
    matchesSessionPageRequest(uriB, uriA, citationPageB, 1, [
      { id: 'p1', text: docAMathCit },
    ]),
    false
  );
  assert.equal(
    matchesSessionPageRequest(uriB, uriB, citationPageB, 1, [
      { id: 'p1', text: docAPlaceholderCit },
    ]),
    true
  );
  assert.equal(
    matchesSessionPageRequest(uriB, uriB, citationPageB, 1, [
      { id: 'p1', text: docAMathCit },
    ]),
    true
  );

  // 行内公式碰撞场景：两篇文档均变为 "Value [[CZINLINEMATH_0]]."
  const mathDocA = 'Value $a$.';
  const mathDocB = 'Value $b$.';
  const mathPageB = {
    pageNumber: 3,
    columnsCount: 1,
    paragraphs: [{ id: 'p1', text: mathDocB }],
  };
  const docAMathProtected = protectMathAndCitations(mathDocA).protectedText;
  assert.equal(docAMathProtected, protectMathAndCitations(mathDocB).protectedText);

  assert.equal(
    matchesSessionPageRequest(uriB, uriA, mathPageB, 3, [
      { id: 'p1', text: docAMathProtected },
    ]),
    false
  );
  assert.equal(
    matchesSessionPageRequest(uriB, uriB, mathPageB, 3, [
      { id: 'p1', text: docAMathProtected },
    ]),
    true
  );
});

test('语言上下文变化时不保留旧语言/旧 epoch 的译文', () => {
  const prev = {
    ...translatedPage,
    targetLanguage: 'zh-CN' as const,
    languageEpoch: 1,
  };
  // 目标语言变化：即使原文未变也不得保留旧语言译文
  const nextLang = {
    ...translatedPage,
    targetLanguage: 'ja' as const,
    languageEpoch: 1,
    translations: [{ id: 'b', translatedText: '第二' }],
  };
  assert.deepEqual(
    mergePageTextWithPreservedTranslations(prev, nextLang).translations,
    [{ id: 'b', translatedText: '第二' }]
  );

  // languageEpoch 变化：同一目标语言也必须丢弃旧 epoch 译文
  const nextEpoch = {
    ...translatedPage,
    targetLanguage: 'zh-CN' as const,
    languageEpoch: 2,
    translations: undefined,
  };
  const mergedEpoch = mergePageTextWithPreservedTranslations(prev, nextEpoch);
  assert.equal(mergedEpoch.translations, undefined);
  assert.equal(mergedEpoch.languageEpoch, 2);
});

test('目标语言切换清空所有已打开 PDF 会话译文并推进 pageTranslateRunId', () => {
  const store = new DocumentSessionStore();
  const uriA = 'file:///papers/a.pdf';
  const uriB = 'file:///papers/b.pdf';

  const a = store.getOrCreate(uriA);
  const b = store.getOrCreate(uriB);
  a.lastPageText = {
    ...translatedPage,
    targetLanguage: 'zh-CN',
    languageEpoch: 1,
  };
  b.lastPageText = {
    ...translatedPage,
    pageNumber: 4,
    targetLanguage: 'zh-CN',
    languageEpoch: 1,
  };
  const runA = store.nextRunId(uriA);
  const runB = store.nextRunId(uriB);
  store.setActivePdf(uriA);

  store.clearAllTranslationsForLanguageSwitch('ja', 2);

  // 所有文档会话的旧译文都被清空，语言上下文更新到最新
  assert.equal(a.lastPageText?.translations, undefined);
  assert.equal(a.lastPageText?.targetLanguage, 'ja');
  assert.equal(a.lastPageText?.languageEpoch, 2);
  assert.equal(a.lastPageText?.paragraphs.length, translatedPage.paragraphs.length);
  assert.equal(b.lastPageText?.translations, undefined);
  assert.equal(b.lastPageText?.targetLanguage, 'ja');
  assert.equal(b.lastPageText?.languageEpoch, 2);

  // 所有文档会话的旧翻译运行号失效（切回另一个已打开 PDF 也不会回放/续写旧语言任务）
  assert.equal(store.isCurrentRun(uriA, runA), false);
  assert.equal(store.isCurrentRun(uriB, runB), false);
  assert.equal(store.getActivePdf(), uriA);
  assert.equal(store.get(uriA), a);
  assert.equal(store.get(uriB), b);

  // 没有 lastPageText 的会话也会推进 runId，不影响空会话状态
  const uriC = 'file:///papers/c.pdf';
  const c = store.getOrCreate(uriC);
  const runC = store.nextRunId(uriC);
  store.clearAllTranslationsForLanguageSwitch('en', 3);
  assert.equal(c.lastPageText, null);
  assert.equal(store.isCurrentRun(uriC, runC), false);
});

test('引文状态按文档隔离，citationRunId 独立递增并在 remove 后重置', () => {
  const store = new DocumentSessionStore();
  const uriA = 'file:///cite-a.pdf';
  const uriB = 'file:///cite-b.pdf';

  const a = store.getOrCreate(uriA);
  const b = store.getOrCreate(uriB);
  assert.equal(a.lastCitationState, null);
  assert.equal(a.citationRunId, 0);

  const runA1 = store.nextCitationRunId(uriA);
  const runB1 = store.nextCitationRunId(uriB);
  assert.equal(runA1, 1);
  assert.equal(runB1, 1);
  assert.equal(store.isCurrentCitationRun(uriA, runA1), true);
  assert.equal(store.isCurrentCitationRun(uriA, runB1), true);
  const runA2 = store.nextCitationRunId(uriA);
  assert.equal(runA2, 2);
  assert.equal(store.isCurrentCitationRun(uriA, runA1), false);
  assert.equal(store.isCurrentCitationRun(uriA, runA2), true);
  // 不影响另一文档
  assert.equal(store.isCurrentCitationRun(uriB, runB1), true);

  a.lastCitationState = {
    uri: uriA,
    runId: runA2,
    status: 'ok',
    references: [],
    citedBy: [],
    related: [],
    localBibliography: []
  };
  assert.equal(b.lastCitationState, null);
  assert.equal(store.get(uriA)?.lastCitationState?.status, 'ok');
  assert.equal(store.get(uriB)?.lastCitationState, null);

  store.remove(uriA);
  assert.equal(store.isCurrentCitationRun(uriA, runA2), false);
  const reopened = store.getOrCreate(uriA);
  assert.equal(reopened.citationRunId, 0);
  assert.equal(reopened.lastCitationState, null);
  assert.equal(store.nextCitationRunId(uriA), 1);
});

test('切换目标语言不清空引文状态', () => {
  const store = new DocumentSessionStore();
  const uri = 'file:///cite-lang.pdf';
  const session = store.getOrCreate(uri);
  session.lastCitationState = {
    uri,
    runId: 1,
    status: 'ok',
    paper: { title: 'Paper', isRetracted: true },
    references: [],
    citedBy: [],
    related: [],
    localBibliography: []
  };
  store.clearAllTranslationsForLanguageSwitch('en', 2);
  assert.equal(session.lastCitationState?.paper?.title, 'Paper');
  assert.equal(session.lastCitationState?.paper?.isRetracted, true);
});

test('triage 状态在文档会话间独立初始化，不共享可变引用', () => {
  const store = new DocumentSessionStore();
  const a = store.getOrCreate('file:///triage-a.pdf');
  const b = store.getOrCreate('file:///triage-b.pdf');

  assert.equal(a.triageIdentityResolved, false);
  assert.equal(a.triageScan, null);
  assert.deepEqual(a.triageCaptions, []);
  assert.equal(a.triageSkimSource, null);
  assert.equal(a.triageRecord, null);
  assert.equal(a.triageGenerating, false);
  assert.equal(a.triageSkimRunId, 0);
  assert.equal(a.triageCaptionRunId, 0);
  assert.deepEqual(a.triageCaptionTranslations, {});

  a.triageCaptions.push({
    id: 'c1',
    kind: 'figure',
    label: 'Figure 1',
    text: 'Caption A',
    pageNumber: 1,
    anchor: { normalizedPrefix: 'figure 1', occurrence: 1 },
  });
  a.triageCaptionTranslations['c1'] = {
    status: 'done',
    text: 'A',
    targetLanguage: 'zh-CN',
    languageEpoch: 0,
  };
  a.triageScan = { scanId: 's-a', status: 'complete', scannedPages: 2, totalPages: 2, failedPages: [] };

  assert.equal(b.triageCaptions.length, 0);
  assert.deepEqual(b.triageCaptionTranslations, {});
  assert.equal(b.triageScan, null);
});

test('triage 泛读运行号与单条图例运行号按文档/图例隔离', () => {
  const store = new DocumentSessionStore();
  const uriA = 'file:///triage-a.pdf';
  const uriB = 'file:///triage-b.pdf';

  const skimA1 = store.nextTriageSkimRunId(uriA);
  const skimA2 = store.nextTriageSkimRunId(uriA);
  const skimB1 = store.nextTriageSkimRunId(uriB);
  assert.equal(skimA1, 1);
  assert.equal(skimA2, 2);
  assert.equal(skimB1, 1);
  assert.equal(store.isCurrentTriageSkimRun(uriA, skimA2), true);
  assert.equal(store.isCurrentTriageSkimRun(uriA, skimA1), false);
  assert.equal(store.isCurrentTriageSkimRun(uriB, skimB1), true);
  assert.equal(store.isCurrentTriageSkimRun('file:///missing.pdf', 1), false);

  const capA1 = store.nextTriageCaptionRunId(uriA, 'caption-1');
  const capA2 = store.nextTriageCaptionRunId(uriA, 'caption-1');
  const capAOther = store.nextTriageCaptionRunId(uriA, 'caption-2');
  assert.equal(capA1, 1);
  assert.equal(capA2, 2);
  assert.equal(capAOther, 3);
  assert.equal(store.isCurrentTriageCaptionRun(uriA, 'caption-1', capA2), true);
  assert.equal(store.isCurrentTriageCaptionRun(uriA, 'caption-1', capA1), false);
  assert.equal(store.isCurrentTriageCaptionRun(uriA, 'caption-2', capAOther), true);
  assert.equal(store.isCurrentTriageCaptionRun(uriA, 'caption-2', capA2), false);
  assert.equal(store.isCurrentTriageCaptionRun(uriB, 'caption-1', capA2), false);
});

test('目标语言切换使所有会话的泛读与图例翻译飞行任务失效并清空图例译文', () => {
  const store = new DocumentSessionStore();
  const uriA = 'file:///triage-a.pdf';
  const uriB = 'file:///triage-b.pdf';
  const a = store.getOrCreate(uriA);
  const b = store.getOrCreate(uriB);

  const skimRunA = store.nextTriageSkimRunId(uriA);
  const skimRunB = store.nextTriageSkimRunId(uriB);
  const capRunA = store.nextTriageCaptionRunId(uriA, 'c1');
  a.triageGenerating = true;
  b.triageGenerating = true;
  a.triageCaptionTranslations['c1'] = {
    status: 'loading',
    targetLanguage: 'zh-CN',
    languageEpoch: 0,
  };
  a.triageRecord = {
    pdfUri: uriA,
    decision: 'skim',
    comment: 'keep me',
    skims: {
      'zh-CN': { problem: 'p', method: 'm', results: 'r', limitations: 'l' },
    },
    updatedAt: 1,
  };

  store.clearAllTranslationsForLanguageSwitch('en', 1);

  assert.equal(store.isCurrentTriageSkimRun(uriA, skimRunA), false);
  assert.equal(store.isCurrentTriageSkimRun(uriB, skimRunB), false);
  assert.equal(store.isCurrentTriageCaptionRun(uriA, 'c1', capRunA), false);
  assert.equal(a.triageGenerating, false);
  assert.equal(b.triageGenerating, false);
  assert.deepEqual(a.triageCaptionTranslations, {});
  assert.deepEqual(a.triageCaptionRuns, {});
  // Persistent triage record and per-language skims survive language switch
  assert.equal(a.triageRecord?.decision, 'skim');
  assert.equal(a.triageRecord?.comment, 'keep me');
  assert.equal(a.triageRecord?.skims['zh-CN']?.problem, 'p');
});
