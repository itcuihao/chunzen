import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DocumentSessionStore,
  hasPageParagraphsChanged,
  isExportRequestValid,
  matchesSessionPageParagraphs,
  mergePageTextWithPreservedTranslations,
} from '../src/services/documentSessionStore.ts';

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
