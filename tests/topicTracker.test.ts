import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TopicTrackerService,
  cleanAcademicAbstract,
  dedupeAndSortTopicPapers,
  normalizeArxivId,
  parseArxivAtomFeed
} from '../src/services/topicTrackerService';
import {
  RetractionWatchService,
  buildRetractionWatchIndexFromCsv
} from '../src/services/retractionWatchService';
import { redactSensitiveText, redactSensitiveUrl } from '../src/utils/fetch';
import type { TopicPaper } from '../src/types/models';

test('cleanAcademicAbstract strips JATS/HTML tags, decodes entities, and removes Abstract prefix', () => {
  const raw = '<jats:title>Abstract</jats:title><jats:p>We show <i>Cd34</i><sup>+</sup> cells &amp; HSCs &lt; 5%.\n  Done.</jats:p>';
  assert.equal(cleanAcademicAbstract(raw), 'We show Cd34 + cells & HSCs < 5%. Done.');
  assert.equal(cleanAcademicAbstract('   '), undefined);
});

test('normalizeArxivId only matches explicit arXiv URLs/prefixes or bare IDs', () => {
  assert.equal(normalizeArxivId('https://arxiv.org/abs/2501.12345v2'), '2501.12345');
  assert.equal(normalizeArxivId('arXiv:2405.00012'), '2405.00012');
  assert.equal(normalizeArxivId('2405.00012v1'), '2405.00012');
  assert.equal(normalizeArxivId('https://example.org/journal/2025.12345'), undefined);
});

test('parseArxivAtomFeed parses entries, cleans summaries, and builds HTTPS links', () => {
  const xml = `
    <feed xmlns="http://www.w3.org/2005/Atom">
      <entry>
        <id>http://arxiv.org/abs/2501.12345v2</id>
        <published>2025-01-20T12:00:00Z</published>
        <title>Dual Source\n Paper</title>
        <summary>Abstract: A &lt;i&gt;clean&lt;/i&gt; &amp; compact summary.</summary>
        <author><name>Ada Lovelace</name></author>
        <author><name>Alan Turing</name></author>
        <arxiv:doi>10.1000/dup</arxiv:doi>
        <link title="pdf" href="http://arxiv.org/pdf/2501.12345v2" />
      </entry>
    </feed>`;

  const papers = parseArxivAtomFeed(xml);
  assert.equal(papers.length, 1);
  assert.equal(papers[0].arxivId, '2501.12345');
  assert.equal(papers[0].title, 'Dual Source Paper');
  assert.equal(papers[0].abstract, 'A clean & compact summary.');
  assert.equal(papers[0].doi, '10.1000/dup');
  assert.equal(papers[0].openAccessPdfUrl, 'https://arxiv.org/pdf/2501.12345v2');
});

test('dedupeAndSortTopicPapers never merges papers with conflicting DOIs even if title and year match', () => {
  const papers: TopicPaper[] = [
    {
      id: 'oa:W1',
      sources: ['openalex'],
      title: 'Shared Generic Title Study',
      authors: ['Author One'],
      year: 2024,
      doi: '10.1000/retracted-paper',
      retractionStatus: 'unknown'
    },
    {
      id: 'oa:W2',
      sources: ['openalex'],
      title: 'Shared Generic Title Study',
      authors: ['Author Two'],
      year: 2024,
      doi: '10.1000/clean-paper',
      retractionStatus: 'unknown'
    }
  ];

  const rw = new RetractionWatchService();
  rw.loadSnapshot(buildRetractionWatchIndexFromCsv(
    'OriginalPaperDOI,RetractionNature\n10.1000/retracted-paper,Retraction',
    'rw.csv'
  ));

  const out = dedupeAndSortTopicPapers(papers, 'newest', rw);
  assert.equal(out.length, 2);
  assert.equal(out.find((p) => p.doi === '10.1000/retracted-paper')?.retractionStatus, 'retracted');
  assert.equal(out.find((p) => p.doi === '10.1000/clean-paper')?.retractionStatus, 'clear');
});

test('TopicTrackerService passes sensitive: true, skips S2 without BYOK key, dedupes OA+arXiv, and enriches RW status', async () => {
  const calls: Array<{ url: string; init: any }> = [];
  const mockFetch = async (url: string, init?: any) => {
    calls.push({ url, init });
    if (url.includes('api.openalex.org')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          results: [{
            id: 'https://openalex.org/W123',
            display_name: 'Dual Source Paper',
            publication_year: 2025,
            publication_date: '2025-01-22',
            cited_by_count: 42,
            doi: 'https://doi.org/10.1000/dup',
            authorships: [{ author: { display_name: 'Ada Lovelace' } }],
            primary_location: { source: { display_name: 'Nature' } },
            abstract_inverted_index: { Hello: [0], world: [1] }
          }]
        })
      };
    }
    if (url.includes('export.arxiv.org')) {
      return {
        ok: true,
        status: 200,
        text: async () => `
          <feed>
            <entry>
              <id>http://arxiv.org/abs/2501.12345v1</id>
              <published>2025-01-20T00:00:00Z</published>
              <title>Dual Source Paper</title>
              <summary>Longer arXiv summary with details.</summary>
              <author><name>Ada Lovelace</name></author>
              <author><name>Alan Turing</name></author>
              <arxiv:doi>10.1000/dup</arxiv:doi>
            </entry>
          </feed>`
      };
    }
    if (url.includes('eutils.ncbi.nlm.nih.gov')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ esearchresult: { idlist: [] } })
      };
    }
    throw new Error(`Unexpected URL called: ${url}`);
  };

  const rw = new RetractionWatchService();
  rw.loadSnapshot(buildRetractionWatchIndexFromCsv(
    'Record ID,OriginalPaperDOI,RetractionNature,Reason\n99,10.1000/dup,Retraction,Fake data',
    'rw.csv'
  ));

  const tracker = new TopicTrackerService({
    fetch: mockFetch,
    openalexApiKey: 'oa-secret-key',
    retractionWatch: rw
  });
  const res = await tracker.search('fibroblast', 'cited');

  assert.ok(calls.some(c => c.url.includes('api_key=oa-secret-key')));
  for (const { url } of calls) {
    assert.doesNotMatch(redactSensitiveUrl(url), /oa-secret-key|fibroblast/);
    assert.doesNotMatch(redactSensitiveText(url), /oa-secret-key|fibroblast/);
  }
  assert.equal(calls.every((c) => c.init?.sensitive === true), true);
  assert.equal(calls.some((c) => c.url.includes('semanticscholar.org')), false);
  assert.equal(res.sources.find((s) => s.source === 'semantic-scholar')?.status, 'skipped');
  assert.equal(res.papers.length, 1);
  assert.deepEqual(res.papers[0].sources, ['openalex', 'arxiv']);
  assert.equal(res.papers[0].citedByCount, 42);
  assert.equal(res.papers[0].retractionStatus, 'retracted');
  assert.equal(res.papers[0].pubPeerUrl, 'https://pubpeer.com/search?q=10.1000%2Fdup');
  assert.match(res.papers[0].abstract || '', /Longer arXiv summary/);
});

test('timeouts abort hanging json and text bodies even when readers ignore abort', { timeout: 2000 }, async () => {
  const signals: AbortSignal[] = [];
  const reads: string[] = [];
  const tracker = new TopicTrackerService({
    timeoutMs: 30,
    fetch: async (_, init) => {
      signals.push(init.signal);
      return {
        ok: true,
        json: () => new Promise(() => reads.push('json')),
        text: () => new Promise(() => reads.push('text'))
      };
    }
  });
  const result = await tracker.search('test');
  assert.deepEqual(reads.sort(), ['json', 'json', 'text']);
  assert.deepEqual(result.sources.map(s => s.status), ['timeout', 'timeout', 'timeout', 'skipped']);
  assert.ok(signals.every(signal => signal.aborted));
});

test('a matching identifier cannot override a conflicting identifier', () => {
  const base: TopicPaper = {
    id: 'a', title: 'Same title', year: 2025, authors: [], sources: ['arxiv'],
    retractionStatus: 'unknown', doi: '10.1000/a', arxivId: '2501.12345'
  };
  for (const change of [{ doi: '10.1000/b' }, { arxivId: '2501.12346' }]) {
    assert.equal(dedupeAndSortTopicPapers([base, { ...base, id: 'b', ...change }], 'newest').length, 2);
  }
});

test('TopicTrackerService calls S2 only when BYOK key is configured', async () => {
  const seenHeaders: Array<Record<string, string>> = [];
  const mockFetch = async (url: string, init?: any) => {
    if (url.includes('semanticscholar.org')) {
      seenHeaders.push(init?.headers || {});
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: [{
            paperId: 'p1',
            title: 'S2 Exclusive Paper',
            year: 2024,
            publicationDate: '2024-09-01',
            citationCount: 7,
            authors: [{ name: 'Grace Hopper' }],
            externalIds: { DOI: '10.5555/s2only' },
            abstract: 'From Semantic Scholar.'
          }]
        })
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ results: [] }),
      text: async () => '<feed></feed>'
    };
  };

  const tracker = new TopicTrackerService({
    fetch: mockFetch,
    semanticScholarApiKey: 'test-s2-key'
  });
  const res = await tracker.search('compiler', 'newest');
  assert.equal(seenHeaders.length, 1);
  assert.equal(seenHeaders[0]['x-api-key'], 'test-s2-key');
  assert.equal(res.sources.find((s) => s.source === 'semantic-scholar')?.status, 'ok');
  assert.equal(res.papers.length, 1);
  assert.equal(res.papers[0].title, 'S2 Exclusive Paper');
});
