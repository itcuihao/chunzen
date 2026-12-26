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

test('右栏跨页图表点击请求预览，不发送跳页消息', () => {
  const tab = readFileSync(new URL('../src/webviews/sidePanel/components/TranslationTab.tsx', import.meta.url), 'utf8');
  const click = tab.match(/const handleArticleClick = [\s\S]*?\n  };/)?.[0];
  assert.ok(click);
  assert.match(click, /if \(scrollToLocalCaption\(e\.currentTarget, captionSpan, query\)\) return;/);
  assert.match(click, /type: 'request-figure-preview'[\s\S]*?setPreview\(request\);\s*postMessage\(request\)/);
  assert.doesNotMatch(click, /find-and-jump-to-caption|jump-to-page/);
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
