import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DoiResolver,
  clearRecentDoiMetadata,
  lookupRecentDoiMetadata
} from '../src/services/doiResolver.ts';
import { mergeJournalMetadata } from '../src/services/journalService.ts';

const originalFetch = globalThis.fetch;

test('parseCrossRefMessage 提取被引数、出版社与基础元数据', () => {
  const meta = DoiResolver.parseCrossRefMessage({
    'container-title': ['Nature'],
    ISSN: ['0028-0836'],
    publisher: 'Springer Nature',
    'is-referenced-by-count': 1234,
    'published-print': { 'date-parts': [[2020, 1, 1]] },
    author: [
      { given: 'Ada', family: 'Lovelace', affiliation: [{ name: 'Lab A' }] },
      { given: 'Alan', family: 'Turing', affiliation: [{ name: 'Lab B' }] }
    ]
  });
  assert.equal(meta.issn, '0028-0836');
  assert.equal(meta.journalName, 'Nature');
  assert.equal(meta.publisher, 'Springer Nature');
  assert.equal(meta.citedByCount, 1234);
  assert.equal(meta.publishYear, '2020');
  assert.equal(meta.firstAuthor, 'Ada Lovelace');
  assert.equal(meta.firstAuthorAffiliation, 'Lab A');
  assert.equal(meta.lastAuthor, 'Alan Turing');
  assert.equal(meta.lastAuthorAffiliation, 'Lab B');
  assert.equal(meta.paperSource, 'crossref');
  assert.equal(meta.isOpenAccess, undefined);
});

test('parseOpenAlexWork 提取被引数、出版社与 Open Access 状态/链接', () => {
  const meta = DoiResolver.parseOpenAlexWork({
    primary_location: {
      source: {
        display_name: 'Cell',
        issn_l: '0092-8674',
        issn: ['0092-8674'],
        host_organization_name: 'Elsevier BV'
      }
    },
    cited_by_count: 987,
    open_access: { is_oa: true, oa_url: 'https://example.org/paper.pdf' },
    publication_year: 2021,
    authorships: [
      { author_position: 'first', author: { display_name: 'First Author' }, institutions: [{ display_name: 'Inst A' }] },
      { author_position: 'last', author: { display_name: 'Last Author' }, raw_affiliation_string: 'Inst B' }
    ]
  });
  assert.equal(meta.issn, '0092-8674');
  assert.equal(meta.journalName, 'Cell');
  assert.equal(meta.publisher, 'Elsevier BV');
  assert.equal(meta.citedByCount, 987);
  assert.equal(meta.isOpenAccess, true);
  assert.equal(meta.openAccessUrl, 'https://example.org/paper.pdf');
  assert.equal(meta.paperSource, 'openalex');
  assert.equal(meta.publishYear, '2021');
  assert.equal(meta.firstAuthor, 'First Author');
  assert.equal(meta.firstAuthorAffiliation, 'Inst A');
  assert.equal(meta.lastAuthor, 'Last Author');
  assert.equal(meta.lastAuthorAffiliation, 'Inst B');
});

test('parseOpenAlexWork 对非 OA 结果返回 isOpenAccess=false 且无链接', () => {
  const meta = DoiResolver.parseOpenAlexWork({
    primary_location: { source: { display_name: 'Science' } },
    cited_by_count: 0,
    open_access: { is_oa: false, oa_url: null }
  });
  assert.equal(meta.isOpenAccess, false);
  assert.equal(meta.openAccessUrl, undefined);
  assert.equal(meta.citedByCount, 0);
});

test('resolveDoi 通过 CrossRef 解析并记住论文级元数据供期刊查询关联', async (t) => {
  clearRecentDoiMetadata();
  globalThis.fetch = (async (input: any) => {
    const url = String(input);
    if (url.includes('api.crossref.org')) {
      return new Response(JSON.stringify({
        status: 'ok',
        message: {
          'container-title': ['Nature'],
          ISSN: ['0028-0836'],
          publisher: 'Springer Nature',
          'is-referenced-by-count': 42,
          'published-print': { 'date-parts': [[2019]] }
        }
      }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = originalFetch; clearRecentDoiMetadata(); });

  const meta = await DoiResolver.resolveDoi('10.1038/s41586-019-0000-0');
  assert.equal(meta.citedByCount, 42);
  assert.equal(meta.publisher, 'Springer Nature');
  assert.equal(meta.issn, '0028-0836');

  assert.equal(lookupRecentDoiMetadata('0028-0836'), undefined);
  assert.equal(lookupRecentDoiMetadata('Nature'), undefined);
  assert.equal(lookupRecentDoiMetadata('10.1038/s41586-019-0000-0')?.citedByCount, 42);
});

test('lookupRecentDoiMetadata 仅精确关联，不因子串误匹配不同期刊', async (t) => {
  clearRecentDoiMetadata();
  globalThis.fetch = (async (input: any) => {
    const url = String(input);
    if (url.includes('api.crossref.org')) {
      return new Response(JSON.stringify({
        status: 'ok',
        message: {
          'container-title': ['Cell'],
          ISSN: ['0092-8674'],
          publisher: 'Elsevier BV',
          'is-referenced-by-count': 55
        }
      }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = originalFetch; clearRecentDoiMetadata(); });

  await DoiResolver.resolveDoi('10.1016/j.cell.2020.0001');

  assert.equal(lookupRecentDoiMetadata('https://doi.org/10.1016/J.CELL.2020.0001')?.citedByCount, 55);
  assert.equal(lookupRecentDoiMetadata('10.1016/j.cell.2020.0002'), undefined);
  assert.equal(lookupRecentDoiMetadata('cell'), undefined);
  assert.equal(lookupRecentDoiMetadata('0092-8674'), undefined);
});

test('resolveDoi 在 CrossRef 不可用时回退 OpenAlex 并解析 OA 字段', async (t) => {
  clearRecentDoiMetadata();
  globalThis.fetch = (async (input: any) => {
    const url = String(input);
    if (url.includes('api.crossref.org')) {
      return new Response('err', { status: 500 });
    }
    if (url.includes('api.openalex.org')) {
      return new Response(JSON.stringify({
        primary_location: {
          source: { display_name: 'PLOS ONE', issn_l: '1932-6203', host_organization_name: 'PLOS' }
        },
        cited_by_count: 77,
        open_access: { is_oa: true, oa_url: 'https://journals.plos.org/x' },
        publication_year: 2022,
        authorships: [{ author_position: 'first', author: { display_name: 'A. Author' } }]
      }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = originalFetch; clearRecentDoiMetadata(); });

  const meta = await DoiResolver.resolveDoi('10.1371/journal.pone.0000000');
  assert.equal(meta.paperSource, 'openalex');
  assert.equal(meta.citedByCount, 77);
  assert.equal(meta.publisher, 'PLOS');
  assert.equal(meta.isOpenAccess, true);
  assert.equal(meta.openAccessUrl, 'https://journals.plos.org/x');
});

test('mergeJournalMetadata 透传论文级字段且不修改原期刊对象', () => {
  const info = { name: 'Nature', issn: '0028-0836', impactFactor: '64.8' };
  const merged = mergeJournalMetadata(info, {
    citedByCount: 10,
    publisher: 'Springer Nature',
    isOpenAccess: true,
    openAccessUrl: 'https://example.org/a.pdf',
    publishYear: '2020',
    paperSource: 'openalex'
  }, '10.1038/x');
  assert.equal(info.name, 'Nature');
  assert.equal((info as any).doi, undefined);
  assert.equal(merged.doi, '10.1038/x');
  assert.equal(merged.impactFactor, '64.8');
  assert.equal(merged.citedByCount, 10);
  assert.equal(merged.publisher, 'Springer Nature');
  assert.equal(merged.isOpenAccess, true);
  assert.equal(merged.openAccessUrl, 'https://example.org/a.pdf');
  assert.equal(merged.publishYear, '2020');
  assert.equal(merged.paperSource, 'openalex');
});

test('doiResolver.ts 不再硬编码 mailto:chunzen@example.com', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../src/services/doiResolver.ts', import.meta.url), 'utf8');
  assert.ok(!source.includes('mailto:chunzen@example.com'));
  assert.ok(!source.includes('chunzen@example.com'));
});

test('CrossRef 缺失值不覆盖 OpenAlex 的论文标识、期刊及关键词', async (t) => {
  t.after(() => { globalThis.fetch = originalFetch; clearRecentDoiMetadata(); });
  globalThis.fetch = async input => Response.json(String(input).includes('api.crossref.org')
    ? { status: 'ok', message: { author: [{ family: 'Smith' }], 'is-referenced-by-count': 0 } }
    : {
        id: 'https://openalex.org/W123456', ids: { pmid: '42', pmcid: 'PMC456' },
        primary_location: { source: { display_name: 'Test Journal', issn_l: '1234-5678' } },
        cited_by_count: 99, keywords: [{ display_name: 'Boron' }],
        open_access: { is_oa: true, oa_url: 'https://example.org/a' }
      });
  const meta = await DoiResolver.resolveDoi('10.1234/article');
  assert.equal(meta.issn, '1234-5678');
  assert.equal(meta.journalName, 'Test Journal');
  assert.equal(meta.pmid, '42');
  assert.equal(meta.pmcId, 'PMC456');
  assert.equal(meta.openAlexId, 'W123456');
  assert.deepEqual(meta.keywords, ['Boron']);
  assert.equal(meta.citedByCount, 0);
  assert.equal(lookupRecentDoiMetadata('doi:10.1234/ARTICLE')?.openAccessUrl, 'https://example.org/a');
  assert.equal(lookupRecentDoiMetadata('1234-5678'), undefined);
  assert.equal(lookupRecentDoiMetadata('Test Journal'), undefined);
});
