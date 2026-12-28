import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import assert from 'node:assert/strict';
import {
  extractKeywordsFromOpenAlex,
  extractKeywordsFromPdfMetadata,
  extractKeywordsFromText,
  mergePaperKeywords,
} from '../src/services/keywordExtractor';
import { resolveJournalCoverUrl } from '../src/services/journalCover';
import {
  buildAcademicLinks,
  buildCanonicalDoiUrl,
  normalizeOpenAlexId,
  normalizePmcId,
  normalizePmid,
} from '../src/services/academicLinks';
import {
  dedupeAndSortTopicPapers,
  TopicTrackerService,
  parsePubMedSummary,
} from '../src/services/topicTrackerService';
import { DocumentSessionStore } from '../src/services/documentSessionStore';
import { PdfEditorProvider } from '../src/pdfEditor/PdfEditorProvider';
import type { JournalInfo, TopicPaper } from '../src/types/models';
import { DoiResolver } from '../src/services/doiResolver';
import { createTranslator } from '../src/webviews/sidePanel/i18n/dictionary';

test('extractKeywordsFromText extracts semicolon-separated English & gene keywords (CNKI/journal style)', () => {
  const sample = `
Abstract: Rapeseed (Brassica napus L.) is one of the most important oilseed crops in China.
Keywords: Rapeseed; Boron; Brassinosteroid; Jasmonic acid; Pectin; BnaA6.BR6OX2; BZR1; BnaA5.JAR1;
Series: (D) Agriculture
Subject: Crop
DOI: 10.27158/d.cnki.ghznu.2026.000148
`;
  const kws = extractKeywordsFromText(sample);
  assert.deepEqual(kws, [
    'Rapeseed',
    'Boron',
    'Brassinosteroid',
    'Jasmonic acid',
    'Pectin',
    'BnaA6.BR6OX2',
    'BZR1',
    'BnaA5.JAR1',
  ]);
});

test('extractKeywordsFromText extracts Chinese keywords and stops at next section marker', () => {
  const sample = `
摘要：本文研究了甘蓝型油菜缺硼胁迫下的分子调控机制。
关键词：甘蓝型油菜；硼；油菜素内酯；茉莉酸；BnaA6.BR6OX2
中图分类号：S565.4  文献标志码：A
1 引言
`;
  const kws = extractKeywordsFromText(sample);
  assert.deepEqual(kws, ['甘蓝型油菜', '硼', '油菜素内酯', '茉莉酸', 'BnaA6.BR6OX2']);
});

test('extractKeywordsFromText supports IEEE Index Terms and comma-separated keywords', () => {
  const sample = `
Index Terms—Transformer, Self-attention, Machine translation, Low-resource NLP.
1. Introduction
Neural machine translation has made rapid progress.
`;
  const kws = extractKeywordsFromText(sample);
  assert.deepEqual(kws, ['Transformer', 'Self-attention', 'Machine translation', 'Low-resource NLP']);
});

test('extractKeywordsFromPdfMetadata and mergePaperKeywords deduplicate case-insensitively while keeping priority order', () => {
  const pdfMeta = extractKeywordsFromPdfMetadata('Keywords: breast cancer; Circular RNA; microRNA');
  const merged = mergePaperKeywords(
    ['Breast Cancer', 'circRNA-miRNA-mRNA'],
    pdfMeta,
    ['MicroRNA', 'biomarkers']
  );
  assert.deepEqual(merged, ['Breast Cancer', 'circRNA-miRNA-mRNA', 'Circular RNA', 'microRNA', 'biomarkers']);
});

test('resolveJournalCoverUrl builds verified Elsevier and Springer Nature cover URLs and returns undefined otherwise', () => {
  assert.equal(
    resolveJournalCoverUrl({ issn: '0009-8981', doi: '10.1016/j.cca.2021.09.013', publisher: 'Elsevier BV' }),
    'https://ars.els-cdn.com/content/image/X00098981.jpg'
  );
  assert.equal(
    resolveJournalCoverUrl({ doi: '10.1038/s41586-021-03819-2', publisher: 'Springer Nature' }),
    'https://media.springernature.com/w158/springer-static/cover-hires/journal/41586'
  );
  assert.equal(
    resolveJournalCoverUrl({ issn: '1234-5678', doi: '10.27158/d.cnki.ghznu.2026.000148', publisher: 'CNKI' }),
    undefined
  );
});

test('buildAcademicLinks always places canonical DOI as primary and third-party platforms as secondary', () => {
  const { primary, secondary } = buildAcademicLinks({
    doi: '10.1016/j.cca.2021.09.013',
    pmid: 'https://pubmed.ncbi.nlm.nih.gov/34537217',
    pmcId: 'PMC8888888',
    openAlexId: 'https://openalex.org/W3199777665',
    title: 'circRNA-miRNA-mRNA in breast cancer',
  });

  assert.ok(primary);
  assert.equal(primary.kind, 'doi');
  assert.equal(primary.primary, true);
  assert.equal(primary.url, 'https://doi.org/10.1016/j.cca.2021.09.013');
  assert.equal(buildCanonicalDoiUrl('doi:10.1016/j.cca.2021.09.013'), 'https://doi.org/10.1016/j.cca.2021.09.013');

  const byKind = new Map(secondary.map((l) => [l.kind, l]));
  assert.equal(byKind.get('pubmed')?.url, 'https://pubmed.ncbi.nlm.nih.gov/34537217/');
  assert.equal(byKind.get('europepmc')?.url, 'https://europepmc.org/article/PMC/PMC8888888');
  assert.equal(byKind.get('openalex')?.url, 'https://openalex.org/W3199777665');
  assert.equal(byKind.get('pubpeer')?.hintKind, 'pubpeer-discussion');
  assert.ok(byKind.get('scholar')?.url.includes('scholar.google.com'));
  assert.ok(byKind.get('semantic-scholar')?.url.includes('semanticscholar.org'));
  assert.ok(secondary.every((l) => l.primary === false));
});

test('identifier normalizers extract clean PMID, PMCID, and OpenAlex IDs', () => {
  assert.equal(normalizePmid('https://pubmed.ncbi.nlm.nih.gov/34537217/'), '34537217');
  assert.equal(normalizePmid('PMID: 34537217'), '34537217');
  assert.equal(normalizePmcId('https://www.ncbi.nlm.nih.gov/pmc/articles/PMC1234567/'), 'PMC1234567');
  assert.equal(normalizeOpenAlexId('https://openalex.org/W3199777665'), 'W3199777665');
});

test('parsePubMedSummary parses NCBI ESummary JSON with DOI, PMID, venue, authors, and date', () => {
  const papers = parsePubMedSummary({
    result: {
      uids: ['34537217'],
      '34537217': {
        uid: '34537217',
        pubdate: '2021 Dec',
        epubdate: '2021 Sep 16',
        source: 'Clin Chim Acta',
        fulljournalname: 'Clinica chimica acta; international journal of clinical chemistry',
        authors: [{ name: 'Zhang M' }, { name: 'Bai X' }],
        title: 'circRNA-miRNA-mRNA in breast cancer.',
        articleids: [
          { idtype: 'pubmed', value: '34537217' },
          { idtype: 'doi', value: '10.1016/j.cca.2021.09.013' },
        ],
      },
    },
  });

  assert.equal(papers.length, 1);
  assert.equal(papers[0].id, 'pmid:34537217');
  assert.equal(papers[0].pmid, '34537217');
  assert.equal(papers[0].doi, '10.1016/j.cca.2021.09.013');
  assert.equal(papers[0].title, 'circRNA-miRNA-mRNA in breast cancer');
  assert.equal(papers[0].year, 2021);
  assert.equal(papers[0].publishedDate, '2021-09-16');
  assert.deepEqual(papers[0].sources, ['pubmed']);
});

test('TopicTrackerService searches PubMed and deduplicates with OpenAlex by DOI while preserving PMID and keywords', async () => {
  const mockFetch = async (url: string) => {
    if (url.includes('api.openalex.org/works')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          results: [
            {
              id: 'https://openalex.org/W3199777665',
              display_name: 'circRNA-miRNA-mRNA in breast cancer',
              doi: 'https://doi.org/10.1016/j.cca.2021.09.013',
              ids: { pmid: 'https://pubmed.ncbi.nlm.nih.gov/34537217' },
              publication_year: 2021,
              publication_date: '2021-09-16',
              cited_by_count: 190,
              keywords: [
                { display_name: 'breast cancer', score: 0.93 },
                { display_name: 'circular RNA', score: 0.92 },
              ],
              authorships: [{ author: { display_name: 'Meilan Zhang' } }],
              primary_location: { source: { display_name: 'Clinica Chimica Acta' } },
            },
          ],
        }),
      };
    }
    if (url.includes('esearch.fcgi')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ esearchresult: { idlist: ['34537217'] } }),
      };
    }
    if (url.includes('esummary.fcgi')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          result: {
            uids: ['34537217'],
            '34537217': {
              uid: '34537217',
              epubdate: '2021 Sep 16',
              source: 'Clin Chim Acta',
              authors: [{ name: 'Zhang M' }],
              title: 'circRNA-miRNA-mRNA in breast cancer.',
              articleids: [
                { idtype: 'pubmed', value: '34537217' },
                { idtype: 'doi', value: '10.1016/j.cca.2021.09.013' },
              ],
            },
          },
        }),
      };
    }
    if (url.includes('export.arxiv.org')) {
      return { ok: true, status: 200, text: async () => '<feed></feed>' };
    }
    return { ok: false, status: 404 };
  };

  const tracker = new TopicTrackerService({ fetch: mockFetch });
  const res = await tracker.search('circRNA breast cancer', 'newest');
  assert.equal(res.papers.length, 1);
  assert.deepEqual(res.papers[0].sources.sort(), ['openalex', 'pubmed']);
  assert.equal(res.papers[0].pmid, '34537217');
  assert.deepEqual(res.papers[0].keywords, ['breast cancer', 'circular RNA']);
});

test('DoiResolver.parseOpenAlexWork extracts keywords, pmid, pmcId, and openAlexId', () => {
  const meta = DoiResolver.parseOpenAlexWork({
    id: 'https://openalex.org/W3199777665',
    ids: {
      openalex: 'https://openalex.org/W3199777665',
      pmid: 'https://pubmed.ncbi.nlm.nih.gov/34537217',
      pmcid: 'https://www.ncbi.nlm.nih.gov/pmc/articles/PMC8888888',
    },
    keywords: [
      { display_name: 'biomarkers', score: 0.73 },
      { display_name: 'microRNA', score: 0.99 },
    ],
    primary_location: {
      source: {
        display_name: 'Clinica Chimica Acta',
        issn_l: '0009-8981',
        issn: ['0009-8981', '1873-3492'],
        host_organization_name: 'Elsevier BV',
      },
    },
  });

  assert.equal(meta.pmid, '34537217');
  assert.equal(meta.pmcId, 'PMC8888888');
  assert.equal(meta.openAlexId, 'W3199777665');
  assert.equal(meta.eissn, '1873-3492');
  assert.deepEqual(meta.keywords, ['microRNA', 'biomarkers']);
});

function journalHarness(enabled: boolean, query: () => Promise<JournalInfo | undefined>) {
  const uri = 'file:///test.pdf';
  const store = new DocumentSessionStore();
  store.getOrCreate(uri);
  const cards: JournalInfo[] = [];
  const keywords: string[][] = [];
  const side = {
    updateJournal: (_uri: string, info: JournalInfo) => cards.push(info),
    updatePaperKeywords: (_uri: string, items: string[]) => keywords.push(items)
  };
  const provider = new PdfEditorProvider({} as any, {} as any, { query } as any, side as any,
    {} as any, { getJournalConfig: () => ({ enabled }) } as any, store);
  const load = () => (provider as any).handleDoiFound(
    uri, '10.1016/example', '0009-8981', 'Local Journal', '2401.12345', ['Boron']
  );
  return { cards, keywords, load, store, uri };
}

test('disabled journal lookup retains local metadata without DOI, journal or cover requests', async t => {
  const resolve = t.mock.method(DoiResolver, 'resolveDoi', async () => ({}));
  const query = t.mock.fn(async () => undefined);
  const { load, cards, keywords } = journalHarness(false, query);
  await load();
  assert.equal(resolve.mock.callCount(), 0);
  assert.equal(query.mock.callCount(), 0);
  assert.deepEqual(keywords, [['Boron']]);
  assert.deepEqual(cards, [{
    doi: '10.1016/example', issn: '0009-8981', name: 'Local Journal',
    arxivId: '2401.12345', keywords: ['Boron']
  }]);
});

test('reopening a URI during DOI or journal failure discards old session results', async t => {
  for (const stage of ['doi', 'journal']) {
    const pending = Promise.withResolvers<never>();
    const started = Promise.withResolvers<void>();
    const fail = () => { started.resolve(); return pending.promise; };
    const resolve = t.mock.method(DoiResolver, 'resolveDoi', stage === 'doi' ? fail : async () => ({}));
    const query = t.mock.fn(fail);
    const { cards, load, store, uri } = journalHarness(true, query);
    const result = load();
    await started.promise;
    store.remove(uri);
    store.getOrCreate(uri);
    pending.reject(new Error('simulated lookup failure'));
    await result;
    assert.equal(query.mock.callCount(), stage === 'doi' ? 0 : 1);
    assert.deepEqual(cards, []);
    resolve.mock.restore();
  }
});

test('keyword boundaries preserve scientific names and wrapped bilingual terms', () => {
  assert.deepEqual(extractKeywordsFromText(
    'Abstract\r\n Keywords: finite element methods;\r\n deep learning;\r\n Rapeseed (Brassica napus L.);\r\n statistics\r\n1. Introduction'
  ), ['finite element methods', 'deep learning', 'Rapeseed (Brassica napus L.)', 'statistics']);
  assert.deepEqual(extractKeywordsFromText('关键词：专业教育；教学；专业：教育学'), ['专业教育', '教学']);
  assert.deepEqual(extractKeywordsFromText('Keywords: cancer; RNA; DNA. We study cancer'), ['cancer', 'RNA', 'DNA']);
  assert.deepEqual(extractKeywordsFromOpenAlex([null, { display_name: 'dna' },
    { display_name: 'DNA', score: 2 }, { display_name: 'RNA', score: 1 }]), ['DNA', 'RNA']);
});

test('biomedical identifiers prevent retraction bleed and match across title and year differences', () => {
  const paper: TopicPaper = {
    id: 'a', title: 'Editorial', year: 2024, sources: ['pubmed'], authors: [], retractionStatus: 'unknown'
  };
  for (const [field, prefix] of [['pmid', ''], ['pmcId', 'PMC']]) {
    const a = { ...paper, [field]: prefix + '123' };
    const b = { ...paper, id: 'b', [field]: prefix + '456', retractionStatus: 'retracted' as const };
    const c = { ...a, id: 'c', title: 'Different title', year: 2023, doi: '10.1234/c' };
    const result = dedupeAndSortTopicPapers([a, b, c], 'relevance');
    assert.deepEqual(result.map(p => [p.id, p.retractionStatus, p.doi]),
      [['a', 'unknown', '10.1234/c'], ['b', 'retracted', undefined]]);
    assert.equal(dedupeAndSortTopicPapers([c, { ...b, doi: c.doi }], 'newest').length, 2);
  }
});

test('PubMed distinguishes HTTP 200 error payloads from a valid empty search', async () => {
  const search = async (first: unknown, second?: unknown) => {
    const tracker = new TopicTrackerService({
      fetch: async url => Response.json(url.includes('esearch') ? first : second)
    });
    return (await tracker.search('term', 'newest', { sources: ['pubmed'] })).sources[0].status;
  };
  const hits = { esearchresult: { idlist: ['123'] } };
  assert.equal(await search({ error: 'invalid' }), 'network');
  assert.equal(await search({ esearchresult: { ERROR: 'invalid', idlist: [] } }), 'network');
  assert.equal(await search(hits, {}), 'network');
  assert.equal(await search(hits, { error: 'invalid', result: { uids: [] } }), 'network');
  assert.equal(await search({ esearchresult: { idlist: [] } }), 'ok');
});

test('canonical identifiers reject spoofed hosts and title truncation preserves Unicode', () => {
  assert.equal(normalizePmid('PMID: 1'), '1');
  assert.equal(normalizePmid('https://pubmed.ncbi.nlm.nih.gov/42/?ref=test'), '42');
  assert.equal(normalizePmid('https://badpubmed.ncbi.nlm.nih.gov/123456'), undefined);
  assert.equal(normalizePmcId('https://example.org/PMC123/'), undefined);
  assert.equal(normalizeOpenAlexId('https://badopenalex.org/W123456'), undefined);
  const title = 'a'.repeat(139) + '𠀀extra';
  const { secondary } = buildAcademicLinks({ title, pubPeerUrl: 'https://pubpeer.com.evil.example/search' });
  for (const kind of ['scholar', 'semantic-scholar', 'pubpeer']) {
    const url = new URL(secondary.find(link => link.kind === kind)!.url);
    assert.equal(url.searchParams.get('q'), 'a'.repeat(139) + '𠀀');
    if (kind === 'pubpeer') assert.equal(url.hostname, 'pubpeer.com');
  }
  for (const pubPeerUrl of ['http://pubpeer.com/', 'javascript:alert(1)', 'https://user@pubpeer.com/']) {
    assert.deepEqual(buildAcademicLinks({ pubPeerUrl }).secondary, []);
  }
});

// Exercise the actual TSX event handlers without a VS Code webview or DOM.
function cardHarness(path: string, modules: Record<string, unknown>) {
  const source = readFileSync(new URL('../src/webviews/' + path + '.tsx', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { fileName: path + '.tsx', compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022
  } });
  const controls: any[] = [];
  const jsx = (tag: string, props: any) => {
    if (tag === 'button' || tag === 'input') controls.push(props);
    return props;
  };
  const state: unknown[] = [];
  let slot = 0;
  const react = {
    useState(initial: unknown) {
      const index = slot++;
      if (index === state.length) state.push(initial);
      return [state[index], (value: unknown) => { state[index] = value; }];
    },
    useEffect() {},
    useMemo: (compute: () => unknown) => compute()
  };
  const imports: Record<string, unknown> = {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx }, 'lucide-react': {},
    '../../../services/academicLinks': { buildAcademicLinks, buildCanonicalDoiUrl },
    '../../../services/keywordExtractor': { mergePaperKeywords }, ...modules
  };
  const exports: Record<string, Function> = {};
  runInNewContext(outputText, { exports, require: (key: string) => imports[key] });
  return (props = {}) => {
    controls.length = slot = 0;
    exports[path.split('/').pop()!](props);
    return controls;
  };
}

test('only combined watches carry the custom label and unedited keyword phrases', () => {
  const messages: any[] = [];
  const state = { paperKeywords: ['Brassica napus', 'Boron'], topicWatchQueries: [] };
  const render = cardHarness('sidePanel/components/PaperKeywordsCard', {
    '../store': { useStore: (select: Function) => select(state) },
    '../i18n': { useI18n: () => ({ t: (key: string) => key }) },
    '../vscode': { postMessage: (msg: unknown) => messages.push(msg) }
  });
  const selectAll = () => render().find(c => c.children === 'keywords.selectAll').onClick();
  const label = () => render().find(c => c.placeholder === 'keywords.labelPlaceholder');
  const enter = (isComposing = false) => label().onKeyDown({ key: 'Enter', nativeEvent: { isComposing } });
  selectAll();
  label().onChange({ target: { value: ' 油菜缺硼 ' } });
  enter(true);
  assert.equal(messages.length, 0);
  enter();
  assert.deepEqual({ ...messages[0] }, {
    type: 'topic-watch-add', addOnly: true, query: 'Brassica napus Boron', sort: 'relevance',
    label: '油菜缺硼', keywords: state.paperKeywords
  });
  assert.equal(label(), undefined);
  selectAll();
  assert.equal(label().value, '');
  render().find(c => c.placeholder === 'keywords.corpusPlaceholder').onChange({ target: { value: 'custom' } });
  enter();
  assert.equal(messages[1].query, 'custom');
  assert.equal(messages[1].label, undefined);
  assert.equal(messages[1].keywords, undefined);
  selectAll();
  label().onChange({ target: { value: 'combined only' } });
  render().find(c => c.children?.includes?.('keywords.addEach')).onClick();
  assert.deepEqual(messages.slice(2).map(m => m.query), state.paperKeywords);
  assert.ok(messages.slice(2).every(m => !('label' in m) && !('keywords' in m) && m.addOnly && m.sort === 'relevance'));
});

test('keyword card retains edited drafts, guards IME and duplicates, and caps individual additions', () => {
  const messages: any[] = [];
  const state = {
    paperKeywords: ['RNA', 'DNA', 'Cells'],
    topicWatchQueries: Array.from({ length: 29 }, (_, i) => ({ query: 'term' + i }))
  };
  const render = cardHarness('sidePanel/components/PaperKeywordsCard', {
    '../store': { useStore: (select: Function) => select(state) },
    '../i18n': { useI18n: () => ({ t: (key: string, args: any) => args?.n ?? key }) },
    '../vscode': { postMessage: (msg: unknown) => messages.push(msg) }
  });
  const input = () => render().find(c => c.onChange);
  const toggle = (term: string) => render().find(c => c.title === term).onClick();
  toggle('RNA');
  input().onChange({ target: { value: 'RNA AND cancer' } });
  toggle('DNA');
  assert.equal(input().value, 'RNA AND cancer');
  input().onKeyDown({ key: 'Enter', nativeEvent: { isComposing: true } });
  input().onChange({ target: { value: 'TERM0' } });
  assert.ok(render().some(c => c.disabled && c.children.includes('keywords.alreadyTracked')));
  input().onKeyDown({ key: 'Enter', nativeEvent: { isComposing: false } });
  assert.equal(messages.length, 0);
  render().find(c => c.children?.includes?.(1)).onClick();
  assert.deepEqual(messages.map(m => m.query), ['RNA']);
  toggle('Cells');
  assert.equal(input().value, 'Cells');
});

test('home card reserves primary styling for DOI and avoids duplicate PubMed buttons', () => {
  const opened: string[] = [];
  const render = cardHarness('home/components/PaperResultCard', {
    '../store': { useHome: () => ({ t: (key: string) => key, tasks: {}, matches: {} }), sources: {} },
    '../vscode': { external: (url: string) => opened.push(url) }
  });
  const paper = { id: 'pmid:42', pmid: '42', url: 'https://pubmed.ncbi.nlm.nih.gov/42/', authors: [], sources: [] };
  const buttons = render({ paper });
  assert.ok(!buttons.some(c => c.className === 'doi-primary'));
  buttons.filter(c => c.className === 'secondary-link').forEach(c => c.onClick());
  assert.equal(opened.filter(url => url === paper.url).length, 1);
  render({ paper: { ...paper, doi: '10.1234/paper' } }).find(c => c.className === 'doi-primary').onClick();
  assert.equal(opened.at(-1), 'https://doi.org/10.1234/paper');
});

test('triage keyword preview expands and bulk selection preserves edits until empty', () => {
  const state = { paperKeywords: ['RNA', 'DNA', 'Cells', 'Genes'], topicWatchQueries: [] };
  const card = cardHarness('sidePanel/components/PaperKeywordsCard', {
    '../store': { useStore: (select: Function) => select(state) },
    '../i18n': { useI18n: () => ({ t: (key: string, args: any) => args?.n ?? key }) }
  });
  const render = () => card({ defaultExpanded: false });
  const header = () => render().find(c => c['aria-expanded'] !== undefined);
  const input = () => render().find(c => c.onChange);
  const action = (key: string) => render().find(c => c.children === key).onClick();
  assert.equal(header()['aria-expanded'], false);
  assert.ok(!render().some(c => c.title === 'RNA'));
  header().onClick();
  render().find(c => c.title === 'RNA').onClick();
  input().onChange({ target: { value: 'custom query' } });
  action('keywords.invertSelection');
  assert.deepEqual(render().filter(c => c['aria-pressed']).map(c => c.title), ['DNA', 'Cells', 'Genes']);
  action('keywords.selectAll');
  assert.equal(render().filter(c => c['aria-pressed']).length, 4);
  header().onClick();
  assert.equal(input(), undefined);
  header().onClick();
  assert.equal(input().value, 'custom query');
  action('keywords.invertSelection');
  assert.equal(input(), undefined);
  action('keywords.selectAll');
  assert.equal(input().value, 'RNA DNA Cells Genes');
});

function tsxControlHarness(path: string, modules: Record<string, unknown>, tags: string[]) {
  const source = readFileSync(new URL('../src/webviews/' + path + '.tsx', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { fileName: path + '.tsx', compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022
  } });
  const controls: any[] = [];
  const jsx = (tag: unknown, props: any) => {
    if (typeof tag === 'string' && tags.includes(tag)) controls.push({ tag, ...props });
    return props;
  };
  const state: unknown[] = [];
  let slot = 0;
  const react = {
    useState(initial: unknown) {
      const index = slot++;
      if (index === state.length) state.push(initial);
      return [state[index], (value: unknown) => { state[index] = value; }];
    },
    useEffect() {},
    useMemo: (compute: () => unknown) => compute(),
    useRef: (current: unknown) => ({ current }),
  };
  const dummyComponent = () => null;
  const componentModule = new Proxy({}, { get: () => dummyComponent });
  const exports: Record<string, Function> = {};
  runInNewContext(outputText, {
    exports,
    document: { activeElement: null },
    require: (key: string) => key in modules ? modules[key] : key === 'react' ? react
      : key === 'react/jsx-runtime' ? { jsx, jsxs: jsx, Fragment: 'Fragment' }
      : key === 'lucide-react' ? new Proxy({}, { get: () => dummyComponent })
      : componentModule,
  });
  return (props = {}) => {
    controls.length = slot = 0;
    exports[path.split('/').pop()!](props);
    return controls;
  };
}

test('FilterBar orders sort options relevance, cited, newest and default store sort is relevance', () => {
  const render = tsxControlHarness('home/components/FilterBar', {
    '../store': {
      useHome: () => ({ filters: {}, sort: 'relevance', t: (key: string) => key, result: undefined, loading: false, input: '' }),
      patch() {}, search() {}, sources: {},
    },
  }, ['select']);
  const sortSelect = render().find(select => select.className === 'end');
  assert.ok(sortSelect);
  assert.deepEqual([...sortSelect.children].map((option: any) => option.value), ['relevance', 'cited', 'newest']);

  const storeSource = readFileSync(new URL('../src/webviews/home/store.ts', import.meta.url), 'utf8');
  assert.match(storeSource, /sort: 'relevance'/);
  assert.match(storeSource, /watch\.sort \?\? 'relevance'/);
  assert.doesNotMatch(storeSource, /watch\.sort \?\? 'newest'/);
});

test('skim no-llm notice explains cloud and OpenAI options and offers a settings entry only for no-llm', () => {
  assert.equal(
    createTranslator('zh-CN')('triage.skim.noLlm'),
    '未配置可用的大模型，请在设置中启用春蝉云端服务，或填写 OpenAI 兼容端点与 Key'
  );
  assert.equal(
    createTranslator('en')('triage.skim.noLlm'),
    'No LLM configured. Enable ChunZen Cloud or set an OpenAI-compatible endpoint and key in Settings.'
  );

  const state: any = {
    journalInfo: null, citationState: null, activePdfUri: 'file:///paper.pdf', targetLanguage: 'zh-CN',
    triageScan: { status: 'complete' }, triageCaptions: [], triageRecord: null,
    triageCaptionTranslations: {}, triageGenerating: false,
    triageNotice: { scope: 'generate', code: 'no-llm' },
  };
  const activated: string[] = [];
  const useStore = Object.assign((select: Function) => select(state), {
    getState: () => ({ ...state, setActiveTab: (tab: string) => activated.push(tab) }),
  });
  const render = tsxControlHarness('sidePanel/components/PaperTriagePanel', {
    '../store': { useStore },
    '../i18n': { useI18n: () => ({ t: (key: string) => key }) },
    '../vscode': { postMessage() {} },
    './PagePreviewModal': { PagePreviewModal: () => null, usePagePreview: () => ({ openPreview() {}, preview: null }) },
    '../../../services/paperTriageExtractor': {
      normalizeTriageComment: (value: string) => value,
      resolvePaperQuality: () => ({ isOpenAccess: undefined }),
      TRIAGE_COMMENT_MAX_LENGTH: 500,
    },
  }, ['button', 'p']);

  const buttons = render().filter(control => control.tag === 'button');
  const settingsButton = buttons.find(control => control.children === 'cloud.settings');
  assert.ok(settingsButton);
  assert.ok(render().some(control => control.tag === 'p' && control.children === 'triage.skim.noLlm'));

  const scrolled: number[][] = [];
  settingsButton.onClick({
    currentTarget: {
      closest: (selector: string) => selector === '.tab-content'
        ? { scrollTo: (x: number, y: number) => scrolled.push([x, y]) }
        : null,
    },
  });
  assert.deepEqual(scrolled, [[0, 0]]);
  assert.deepEqual(activated, ['settings']);

  state.triageNotice = { scope: 'generate', code: 'llm-failed' };
  const failedControls = render();
  assert.ok(!failedControls.some(control => control.tag === 'button' && control.children === 'cloud.settings'));
  assert.ok(failedControls.some(control => control.tag === 'p' && control.children === 'triage.skim.llmFailed'));
});
