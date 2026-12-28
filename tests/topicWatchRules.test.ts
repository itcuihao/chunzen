import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getTopicRuleKey,
  hasPositiveCondition,
  matchesAuthorList,
  matchesExcludeTerms,
  matchesIssnList,
  normalizeIssn,
  parseNegativeShorthand,
} from '../src/services/topicWatchRules';
import {
  TopicTrackerService,
  buildArxivSearchQuery,
  buildPubMedSearchTerm,
} from '../src/services/topicTrackerService';
import { TopicWatchService } from '../src/services/topicWatchService';

test('normalizeIssn validates format and mod-11 check digit', () => {
  assert.equal(normalizeIssn('0009-8981'), '0009-8981');
  assert.equal(normalizeIssn('00098981'), '0009-8981');
  assert.equal(normalizeIssn('ISSN: 0009-8981'), '0009-8981');
  assert.equal(normalizeIssn('0378-5955'), '0378-5955');
  assert.equal(normalizeIssn('0009-8982'), undefined);
  assert.equal(normalizeIssn('not-an-issn'), undefined);
});

test('parseNegativeShorthand extracts -term and -"phrase" while keeping hyphenated terms/DOI/ISSN', () => {
  assert.deepEqual(parseNegativeShorthand('Boron -battery -steel'), {
    positiveQuery: 'Boron',
    excludeTerms: ['battery', 'steel'],
  });
  assert.deepEqual(parseNegativeShorthand('Boron -"lithium battery" Boron-deficiency COVID-19'), {
    positiveQuery: 'Boron Boron-deficiency COVID-19',
    excludeTerms: ['lithium battery'],
  });
  assert.deepEqual(parseNegativeShorthand('10.1016/j.cca.2021.09.013 0009-8981'), {
    positiveQuery: '10.1016/j.cca.2021.09.013 0009-8981',
    excludeTerms: [],
  });
  assert.equal(parseNegativeShorthand('Boron -"unclosed').error, 'unclosed-quote');
});

test('matchesExcludeTerms respects word boundaries, CJK substrings, and excludes only title/abstract', () => {
  assert.equal(
    matchesExcludeTerms({ title: 'Environmental modeling', abstract: 'Iron-free soil' }, ['iron']),
    true
  );
  assert.equal(
    matchesExcludeTerms({ title: 'Environmental modeling', abstract: 'Plant nutrition' }, ['iron']),
    false
  );
  assert.equal(
    matchesExcludeTerms({ title: '甘蓝型油菜缺硼响应', abstract: '电池材料' }, ['电池']),
    true
  );
  assert.equal(
    matchesExcludeTerms({ title: 'Boron deficiency in plants', abstract: 'Seed yield' }, ['lithium battery']),
    false
  );
});

test('getTopicRuleKey is order-independent and ignores display/schedule fields', () => {
  const a = getTopicRuleKey({
    query: 'Boron',
    excludeTerms: ['battery', 'steel'],
    issns: ['0009-8981', '0022-1007'],
  });
  const b = getTopicRuleKey({
    query: ' boron ',
    excludeTerms: ['Steel', 'Battery'],
    issns: ['0022-1007', '0009-8981'],
  });
  assert.equal(a, b);
  assert.equal(hasPositiveCondition({ query: '', issns: ['0009-8981'] }), true);
  assert.equal(hasPositiveCondition({ query: '', excludeTerms: ['battery'] }), false);
});

test('buildArxivSearchQuery uses AND across multi-word terms instead of loose OR', () => {
  const q = buildArxivSearchQuery({
    query: 'DPT "cancer-associated fibroblasts" liver',
    excludeTerms: ['video diffusion'],
  });
  assert.equal(
    q,
    '(all:DPT AND all:"cancer-associated fibroblasts" AND all:liver) ANDNOT (ti:"video diffusion" OR abs:"video diffusion")'
  );
});

test('buildPubMedSearchTerm composes positive query, ISSN, author, and NOT clauses', () => {
  const term = buildPubMedSearchTerm({
    query: 'Boron',
    issns: ['0009-8981'],
    authors: [{ name: 'Zhang Y' }],
    excludeTerms: ['battery'],
  });
  assert.equal(term, '(Boron) AND (0009-8981[ta]) AND ("Zhang Y"[au]) NOT (battery[tiab])');
});

test('TopicTrackerService skips arXiv/S2 on ISSN watches and matches authors beyond index 8', async () => {
  const fullAuthors = Array.from({ length: 12 }, (_, i) => `Author ${i + 1}`);
  fullAuthors[11] = 'Target Last Author';
  const mockFetch = async (url: string) => {
    if (url.includes('api.openalex.org/works')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          results: [
            {
              id: 'https://openalex.org/W999',
              display_name: 'Boron signaling in rapeseed',
              publication_year: 2026,
              publication_date: '2026-01-10',
              authorships: fullAuthors.map((name) => ({ author: { display_name: name } })),
              primary_location: { source: { display_name: 'Clinica Chimica Acta', issn: ['0009-8981'] } },
            },
          ],
        }),
      };
    }
    if (url.includes('esearch.fcgi')) {
      return { ok: true, status: 200, json: async () => ({ esearchresult: { idlist: [] } }) };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const tracker = new TopicTrackerService({ fetch: mockFetch, semanticScholarApiKey: 's2-key' });
  const res = await tracker.searchBySpec({
    query: 'Boron',
    issns: ['0009-8981'],
    authors: [{ name: 'Target Last Author' }],
  });
  assert.equal(res.papers.length, 1);
  assert.equal(res.sources.find((s) => s.source === 'arxiv')?.status, 'skipped');
  assert.equal(res.sources.find((s) => s.source === 'semantic-scholar')?.status, 'skipped');
  assert.equal(matchesAuthorList(fullAuthors, [{ name: 'target last author' }]), true);
  assert.equal(matchesIssnList(['0009-8981'], ['0009-8981'], false), true);
});

test('TopicWatchService allows distinct Boron exclusion rules, protects baseline on reorder, bumps ruleRevision on change', async () => {
  const map = new Map<string, unknown>();
  const service = new TopicWatchService({
    get: (k) => map.get(k),
    update: async (k, v) => { map.set(k, structuredClone(v)); },
  });

  await service.addOrUpdate('Boron', 'newest', { excludeTerms: ['battery', 'steel'] });
  await service.addOrUpdate('Boron', 'newest', { excludeTerms: ['plant'] });
  await service.addOrUpdate('', 'newest', { kind: 'journal', issns: ['0009-8981'] });
  assert.equal(service.list().length, 3);

  const first = service.list().find((w) => w.excludeTerms?.includes('battery'))!;
  await service.recordSearchResults(first, 'newest', ['p1'], false, 0);
  await service.update(first.id, { excludeTerms: ['steel', 'battery'] });
  const reordered = service.list().find((w) => w.id === first.id)!;
  assert.equal(reordered.ruleRevision, 0);
  assert.deepEqual(reordered.knownPaperIds, ['p1']);

  await service.update(first.id, { excludeTerms: ['battery', 'ceramic'] });
  const changed = service.list().find((w) => w.id === first.id)!;
  assert.equal(changed.ruleRevision, 1);
  assert.equal(changed.knownPaperIds, undefined);

  // Stale result from revision 0 must be ignored
  await service.recordSearchResults(changed, 'newest', ['stale'], false, 0);
  assert.equal(service.list().find((w) => w.id === first.id)?.knownPaperIds, undefined);
});
