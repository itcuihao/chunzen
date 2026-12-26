import ts from 'typescript';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { ReflowView } from '../src/webviews/pdfViewer/reflowView.ts';
import { extractPaperTriage } from '../src/services/paperTriageExtractor.ts';
import { captionPatterns, findTriageCaption, matchesCaption, scrollToLocalCaption } from '../src/webviews/captionLinks.ts';
import { positionCitationPopover } from '../src/webviews/citationPopover.ts';

test('图表按类型和完整编号定位，分图可以回退到主图', () => {
  const [panel, figure] = captionPatterns('Fig. 2b');
  assert.ok(panel.test('Figure 2B. Results'));
  assert.ok(!panel.test('Figure 2. Results'));
  assert.ok(figure.test('图 2：结果'));
  assert.ok(!figure.test('Table 2. Results'));
  assert.ok(!figure.test('Figure 20. Results'));
  assert.ok(!figure.test('See Fig. 2.'));
  assert.ok(captionPatterns('表 S1')[0].test('Table S1. Results'));
});

test('引用卡片随实际高度翻转，始终避开工具栏和视口边缘', () => {
  const globals = globalThis as any;
  const original = globals.window;
  let height = 100;
  const card = { style: {}, getBoundingClientRect: () => ({ width: 340, height }) } as HTMLElement;
  const rect = { left: 450, top: 320, bottom: 340 };
  try {
    globals.window = { innerWidth: 500, innerHeight: 500 };
    positionCitationPopover(card, rect);
    assert.deepEqual(card.style, { left: '148px', top: '348px' });
    height = 240;
    positionCitationPopover(card, rect);
    assert.equal(card.style.top, '72px');
    height = 432;
    positionCitationPopover(card, { ...rect, left: -5 });
    assert.deepEqual(card.style, { left: '12px', top: '52px' });
  } finally {
    if (original === undefined) delete globals.window;
    else globals.window = original;
  }
});

test('右栏只滚动到当前文章的图注，跳过引用自身，跨页保持原位', () => {
  const calls: unknown[] = [];
  const source = {} as Element;
  const paragraph = (textContent: string, isSource = false) => ({
    textContent,
    contains: (node: Element) => isSource && node === source,
    scrollIntoView: (options: ScrollIntoViewOptions) => calls.push([textContent, options]),
    animate: () => calls.push('flash')
  });
  const article = { querySelectorAll: () => [
    paragraph('Fig. 2 shows the result.', true), paragraph('Table 2. Data'), paragraph('Figure 2. Results')
  ] } as unknown as Element;
  assert.equal(scrollToLocalCaption(article, source, 'Fig. 3'), false);
  assert.deepEqual(calls, []);
  assert.equal(scrollToLocalCaption(article, source, 'Fig. 2'), true);
  assert.deepEqual(calls, [['Figure 2. Results', { behavior: 'smooth', block: 'start' }], 'flash']);
});

test('图表预览和图注查找只读取页面，不触发左栏导航或修改历史', () => {
  const viewer = readFileSync(new URL('../src/webviews/pdfViewer/index.ts', import.meta.url), 'utf8');
  for (const name of ['resolveCaptionTarget', 'handleRequestFigurePreview']) {
    const start = viewer.indexOf(`async function ${name}(`);
    const end = viewer.indexOf('\n}', start);
    assert.ok(start >= 0 && end > start, name);
    const body = viewer.slice(start, end);
    assert.doesNotMatch(body, /\b(?:goToPage|recordJumpBefore|handleTriageJumpCaption|findAndJumpToCaption|currentPage|leftViewMode|scrollIntoView|scrollTop)\b/);
    if (name === 'handleRequestFigurePreview') {
      assert.match(body, /document\.createElement\('canvas'\)/);
      assert.match(body, /type: 'figure-preview-result'/);
    }
  }
});

test('引文键无需图注匹配，直接离屏渲染指定页', async () => {
  const viewer = readFileSync(new URL('../src/webviews/pdfViewer/index.ts', import.meta.url), 'utf8');
  const handler = viewer.match(/async function handleRequestFigurePreview\([\s\S]*?\n}/)?.[0];
  assert.ok(handler);
  const calls: unknown[] = [];
  const { outputText } = ts.transpileModule(handler, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  const render = runInNewContext(outputText + '\nhandleRequestFigurePreview', {
    totalPages: 12,
    pdfDoc: {
      getPage(page: number) {
        calls.push(page);
        return {
          getViewport: () => ({ width: 500, height: 700 }),
          render: () => ({ promise: Promise.resolve(calls.push('render')) })
        };
      }
    },
    document: { createElement: () => ({ getContext: () => ({}), toDataURL: () => 'data:image/jpeg;base64,abc' }) },
    vscode: { postMessage: (msg: { ok: boolean; pageNumber: number }) => calls.push([msg.ok, msg.pageNumber]) }
  });
  await render({ type: 'request-figure-preview', requestId: 42, query: 'Smith2023', pageNumber: 9 });
  assert.deepEqual(calls, [9, 'render', [true, 9]]);
});

test('右栏图表和三处引文入口共享页面预览，不请求左栏导航', () => {
  const component = (name: string) => readFileSync(new URL(`../src/webviews/sidePanel/components/${name}.tsx`, import.meta.url), 'utf8');
  const tab = component('TranslationTab');
  const citations = component('CitationPanel');
  for (const source of [tab, citations]) {
    assert.match(source, /<PagePreviewModal\b/);
    assert.match(source, /openPreview\(\{\s*type: 'request-figure-preview'/);
    assert.doesNotMatch(source, /find-and-jump-to-caption|jump-to-page|scroll:\s*true/);
  }
  const click = tab.match(/const handleArticleClick = [\s\S]*?\n  };/)?.[0];
  assert.ok(click);
  assert.match(click, /if \(scrollToLocalCaption\(e\.currentTarget, captionSpan, query\)\) return;[\s\S]*?openPreview\(/);
  assert.equal(citations.match(/previewCitation\(open\.key, local\);\s*closeNow\(\)/g)?.length, 2);
  assert.match(citations, /previewCitation\(entry\.key, local\)/);
  assert.match(citations, /pageNumber: local\.pageNumber,[\s\S]*?}, local\.text\)/);
  const modal = component('PagePreviewModal');
  assert.match(modal, /postMessage\(request\)/);
  assert.match(modal, /current\.request\.requestId !== msg\.requestId \|\| current\.request\.pdfUri !== msg\.pdfUri/);
});

test('图注搜索跳过正文动词，保留标题大小写', () => {
  const [pattern] = captionPatterns('Fig. 2');
  const lines = ['Fig. 2 shows results', 'Fig. 2 reveals trends', 'Figure 2. Results'];
  assert.equal(lines.find(line => matchesCaption(line, pattern)), lines[2]);
  assert.ok(matchesCaption('Figure 2 Results', pattern));
});

test('扫描图注按类型、补充编号及缩写查找页码', () => {
  const { captions } = extractPaperTriage([
    { pageNumber: 1, id: 'body', blockType: 'figure-caption', text: 'Fig. 2 shows the results.' },
    { pageNumber: 4, id: 'fig', text: 'Figure 2. Results' },
    { pageNumber: 6, id: 'table', text: 'Supplementary Table S1. Measurements' }
  ], 'scan');
  assert.equal(captions[0].anchor.paragraphId, 'body');
  assert.equal(findTriageCaption(captions, 'Fig. 2')?.pageNumber, 4);
  assert.equal(findTriageCaption(captions, 'Fig. 2 C')?.pageNumber, 4);
  assert.equal(findTriageCaption(captions, 'Table S1')?.pageNumber, 6);
  assert.equal(findTriageCaption(captions, 'Fig. S1'), undefined);
});

test('精读跳转与活动段落均可定位没有 reflow-para 类的表格行', () => {
  const row = { tagName: 'TR', classList: { add: (name: string) => assert.equal(name, 'active') } };
  const view = Object.assign(Object.create(ReflowView.prototype), {
    container: {
      querySelector: (selector: string) => selector === '[data-paragraph-id="r1"]' ? row : null,
      querySelectorAll: () => []
    }
  });
  assert.equal(view.findParagraph('r1'), row);
  view.setActiveParagraph('r1');
});
