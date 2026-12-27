import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PdfEditorProvider } from '../src/pdfEditor/PdfEditorProvider.ts';
import { DocumentSessionStore } from '../src/services/documentSessionStore.ts';
import { hasTriageState, type SyncPageTranslationMessage } from '../src/types/messages.ts';
import { ReflowView } from '../src/webviews/pdfViewer/reflowView.ts';

function setup() {
  const uri = 'file:///paper.pdf';
  const store = new DocumentSessionStore();
  const page = { pageNumber: 1, paragraphs: ['A', 'B', 'C'].map(id => ({ id, text: id })) };
  const open = () => {
    store.setActivePdf(uri);
    store.getOrCreate(uri).lastPageText = page;
  };
  open();
  const updates: Omit<SyncPageTranslationMessage, 'type'>[] = [];
  const viewer: unknown[] = [];
  const calls: Array<ReturnType<typeof Promise.withResolvers<{ text: string; engine: string }>>> = [];
  let epoch = 1;
  const side = {
    getLanguageSnapshot: () => ({ languageEpoch: epoch, targetLanguage: 'zh-CN' }),
    isLanguageSnapshotCurrent: (s: { languageEpoch: number }) => s.languageEpoch === epoch,
    syncPageTranslation: (_uri: string, update: typeof updates[number]) => updates.push(update)
  };
  const service = {
    translate() {
      const call = Promise.withResolvers<{ text: string; engine: string }>();
      calls.push(call);
      return call.promise;
    }
  };
  const provider = new PdfEditorProvider({} as any, service as any, {} as any, side as any,
    { add() {} } as any, {} as any, store);
  const panel = { webview: { postMessage: (msg: unknown) => viewer.push(msg) } };
  (provider as any).activeWebviewPanel = panel;
  (provider as any).panelUris.set(panel, uri);
  const click = (id: string, text = id) => (side as any).onTranslateParagraphRequested({
    type: 'translate-paragraph', pdfUri: uri, pageNumber: 1, paragraph: { id, text }
  });
  const finish = (i: number) => calls[i].resolve({ text: '译文' + i, engine: 'stub' });
  return { click, calls, finish, updates, viewer, store, uri, open, changeLanguage: () => epoch++ };
}

test('译文和双语模式均在点译等待时显示本地化状态提示', () => {
  const tab = readFileSync(new URL('../src/webviews/sidePanel/components/TranslationTab.tsx', import.meta.url), 'utf8');
  const pending = tab.slice(tab.indexOf('const renderPendingClickParagraph ='), tab.indexOf('const clickHint ='));
  assert.match(pending, /role="status"\s+aria-live="polite"[^>]*>[\s\S]*?t\('translation\.translatingPara'\)/);
  for (const mode of ['Translated', 'Bilingual']) {
    const body = tab.split(`const render${mode}ParagraphNode =`)[1].split('\n  };')[0];
    assert.match(body, /pendingClickParaIds\.includes\(para\.id\);\s*if \(isPendingClick\) return renderPendingClickParagraph\(/);
  }
});

test('快速点译独立完成，重复点击去重，整页任务保持有效', async () => {
  const { click, calls, finish, updates, viewer, store, uri } = setup();
  const run = store.nextRunId(uri);
  const requests = ['A', 'B', 'A', 'C'].map(id => click(id));
  assert.equal(calls.length, 3);
  [2, 0, 1].forEach(finish);
  await Promise.all(requests);
  assert.equal(store.isCurrentRun(uri, run), true);
  assert.deepEqual(updates.map(u => u.single?.paragraphId), ['C', 'A', 'B']);
  assert.ok(updates.every(u => u.streaming === undefined && u.progress === undefined));
  assert.equal(viewer.length, 3);
});

test('失败只结束对应段落，允许重试', async () => {
  const { click, calls, finish, updates } = setup();
  const first = click('A');
  calls[0].reject(new Error('offline'));
  await first;
  assert.equal(updates[0].single?.paragraphId, 'A');
  assert.equal(updates[0].single?.error, 'offline');
  const retry = click('A');
  finish(1);
  await retry;
  assert.equal(updates[1].translations[0].translatedText, '译文1');
});

test('切换语言、同 URI 重开后旧回包不能提交或清除新请求', async () => {
  const { click, calls, finish, updates, viewer, changeLanguage, store, uri, open } = setup();
  const oldLanguage = click('A');
  changeLanguage();
  const oldSession = click('A');
  store.remove(uri);
  open();
  const current = click('A');
  finish(0);
  finish(1);
  await Promise.all([oldLanguage, oldSession]);
  const duplicate = click('A');
  assert.equal(calls.length, 3);
  finish(2);
  await Promise.all([current, duplicate]);
  assert.equal(viewer.length, 1);
  assert.deepEqual(updates.map(u => u.translations[0].translatedText), ['译文2']);
});

test('同页重排复用段落 ID 时，旧请求不拦截新点译，旧译文不进入侧栏或缓存', async () => {
  const { click, calls, finish, updates, viewer, store, uri } = setup();
  const first = click('A');
  store.get(uri)!.lastPageText!.paragraphs[0].text = 'New source';
  const second = click('A', 'New source');
  assert.equal(calls.length, 2);
  finish(0);
  await first;
  assert.equal(updates.length, 0);
  assert.equal(viewer.length, 0);
  finish(1);
  await second;
  assert.deepEqual(updates[0].translations, [{ id: 'A', translatedText: '译文1' }]);
  assert.equal((viewer[0] as any).translations[0].sourceText, 'New source');
});

test('空筛读记录仍算新论文，决定、批注、速读任一项可恢复翻译页', () => {
  const empty = { pdfUri: 'paper', decision: null, comment: ' ', skims: {}, updatedAt: 0 };
  assert.equal(hasTriageState(null), false);
  assert.equal(hasTriageState(empty), false);
  assert.equal(hasTriageState({ ...empty, decision: 'skim' }), true);
  assert.equal(hasTriageState({ ...empty, comment: 'note' }), true);
  assert.equal(hasTriageState({ ...empty, skims: { ja: { problem: '', method: '', results: '', limitations: '' } } }), true);
});

test('隐藏精读视图合并多次数据和高亮更新，显示后只渲染最新一页一次', () => {
  let hidden = true;
  const view = Object.create(ReflowView.prototype) as ReflowView;
  const renders: number[] = [];
  Object.assign(view, {
    container: { classList: { contains: (name: string) => name === 'hidden' && hidden } },
    render() { renders.push(this.pageNumber); }
  });
  view.setData(1, []);
  view.setHighlights([]);
  view.setData(2, []);
  assert.deepEqual(renders, []);
  hidden = false;
  view.ensureRendered();
  view.ensureRendered();
  assert.deepEqual(renders, [2]);
  view.setHighlights([]);
  view.setData(3, []);
  assert.deepEqual(renders, [2, 2, 3]);
});
