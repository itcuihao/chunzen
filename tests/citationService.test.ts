import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CitationService,
  parseOpenAlexPaper,
  parseOpenAlexWork,
  parseSemanticScholarPaper
} from '../src/services/citationService.ts';

function jsonResponse(body: any, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const openAlexMain = {
  id: 'https://openalex.org/W1',
  title: 'Main Paper Title',
  publication_year: 2020,
  doi: 'https://doi.org/10.1000/main',
  cited_by_count: 42,
  is_retracted: true,
  abstract_inverted_index: { Main: [0], paper: [1], abstract: [2] },
  open_access: { is_oa: true, oa_url: 'https://example.org/main.pdf' },
  best_oa_location: { pdf_url: 'https://example.org/main.pdf' },
  authorships: [
    { author: { display_name: 'Ada Lovelace' } },
    { author: { display_name: 'Alan Turing' } }
  ],
  primary_location: {
    landing_page_url: 'https://doi.org/10.1000/main',
    source: { display_name: 'Journal of Main', host_organization_name: 'Publisher' }
  },
  biblio: { volume: '12', issue: '3', first_page: '1', last_page: '9' },
  referenced_works: ['https://openalex.org/W2', 'https://openalex.org/W3'],
  related_works: ['https://openalex.org/W4']
};

test('parseOpenAlexWork 解析元数据、摘要、撤稿与安全 OA PDF', () => {
  const parsed = parseOpenAlexWork(openAlexMain)!;
  assert.equal(parsed.title, 'Main Paper Title');
  assert.equal(parsed.year, 2020);
  assert.equal(parsed.doi, '10.1000/main');
  assert.equal(parsed.abstract, 'Main paper abstract');
  assert.equal(parsed.isRetracted, true);
  assert.equal(parsed.pdfUrl, 'https://example.org/main.pdf');
  assert.equal(parsed.authors?.length, 2);
  assert.equal(parsed.pages, '1-9');

  const paper = parseOpenAlexPaper(openAlexMain)!;
  assert.equal(paper.isRetracted, true);
  assert.equal(paper.openAlexId, 'W1');

  // 未提供 is_retracted 时保持未知（undefined），不能默认 false
  const unknown = parseOpenAlexPaper({ ...openAlexMain, is_retracted: undefined })!;
  assert.equal(unknown.isRetracted, undefined);

  // 非 https 的 PDF 链接被丢弃
  const unsafe = parseOpenAlexWork({
    ...openAlexMain,
    best_oa_location: { pdf_url: 'http://example.org/paper.pdf' },
    open_access: { is_oa: true, oa_url: 'javascript:alert(1)' }
  })!;
  assert.equal(unsafe.pdfUrl, undefined);
});

test('parseOpenAlexWork: arXiv PDF 优先，忽略 open_access.oa_url landing page，保留 DOI 链接', () => {
  const withArxiv = parseOpenAlexWork({
    ...openAlexMain,
    ids: { arxiv: 'https://arxiv.org/abs/2301.12345v2' },
    open_access: { is_oa: true, oa_url: 'https://publisher.example/landing/123' },
    best_oa_location: { pdf_url: 'https://publisher.example/paper.pdf' },
    primary_location: {
      landing_page_url: 'https://publisher.example/article/123',
      pdf_url: 'https://publisher.example/primary.pdf',
      source: { display_name: 'Journal of Main', host_organization_name: 'Publisher' }
    }
  })!;
  assert.equal(withArxiv.arxivId, '2301.12345v2');
  assert.equal(withArxiv.pdfUrl, 'https://arxiv.org/pdf/2301.12345v2');
  assert.equal(withArxiv.landingUrl, 'https://publisher.example/article/123');

  const onlyOaUrl = parseOpenAlexWork({
    ...openAlexMain,
    ids: undefined,
    best_oa_location: { oa_url: 'https://publisher.example/landing/123' },
    primary_location: {
      landing_page_url: undefined,
      source: { display_name: 'Journal of Main' }
    },
    locations: [{ landing_page_url: 'https://publisher.example/landing/123' }]
  })!;
  // oa_url is a landing page, never promoted to pdfUrl; DOI fallback stays available
  assert.equal(onlyOaUrl.pdfUrl, undefined);
  assert.equal(onlyOaUrl.landingUrl, 'https://doi.org/10.1000/main');

  const bestFallback = parseOpenAlexWork({
    ...openAlexMain,
    ids: undefined,
    open_access: { is_oa: true, oa_url: 'https://publisher.example/landing/123' },
    best_oa_location: { pdf_url: 'http://insecure.example/paper.pdf' },
    primary_location: {
      landing_page_url: undefined,
      pdf_url: 'https://publisher.example/primary.pdf',
      source: { display_name: 'Journal of Main' }
    }
  })!;
  assert.equal(bestFallback.pdfUrl, 'https://publisher.example/primary.pdf');
});

test('OpenAlex 三向引文查询：DOI 精确查询、有界批量/分页、敏感请求标记与 API Key', async () => {
  const calls: Array<{ url: string; init: any }> = [];
  const fetchMock = async (url: string, init?: any) => {
    calls.push({ url, init });
    if (url.includes('/works/https://doi.org/')) return jsonResponse(openAlexMain);
    if (url.includes('filter=openalex_id:W2')) {
      return jsonResponse({ results: [
        { id: 'https://openalex.org/W2', title: 'Ref Two', publication_year: 2018 },
        { id: 'https://openalex.org/W3', title: 'Ref Three', publication_year: 2019 }
      ] });
    }
    if (url.includes('filter=openalex_id:W4')) {
      return jsonResponse({ results: [{ id: 'https://openalex.org/W4', title: 'Related Four', publication_year: 2021 }] });
    }
    if (url.includes('filter=cites:W1')) {
      return jsonResponse({ results: [{ id: 'https://openalex.org/W5', title: 'Citing Five', publication_year: 2022, cited_by_count: 3 }] });
    }
    return jsonResponse({ results: [] });
  };
  const service = new CitationService({
    fetch: fetchMock,
    openalexApiKey: 'oa-secret-key',
    pageSize: 2
  });
  const result = await service.lookupPaper({ doi: '10.1000/main' });
  assert.equal(result.status, 'ok');
  assert.equal(result.source, 'openalex');
  assert.equal(result.paper?.isRetracted, true);
  assert.equal(result.paper?.title, 'Main Paper Title');
  assert.deepEqual(result.references.items.map(w => w.id.split('/').pop()), ['W2', 'W3']);
  assert.deepEqual(result.citedBy.items.map(w => w.id.split('/').pop()), ['W5']);
  assert.deepEqual(result.related.items.map(w => w.id.split('/').pop()), ['W4']);
  assert.equal(result.paper?.abstract, 'Main paper abstract');
  assert.ok(calls.every(c => c.init?.sensitive === true));
  assert.ok(calls.every(c => c.url.includes('api_key=oa-secret-key')));
});

test('OpenAlex 分页有界且不会无限拉取', async () => {
  let pages = 0;
  const fetchMock = async (url: string) => {
    if (url.includes('/works/https://doi.org/')) return jsonResponse({ ...openAlexMain, referenced_works: [], related_works: [] });
    if (url.includes('filter=cites:W1')) {
      pages += 1;
      return jsonResponse({ results: [
        { id: `https://openalex.org/WC${pages}a`, title: `Citing A page ${pages}`, publication_year: 2020 },
        { id: `https://openalex.org/WC${pages}b`, title: `Citing B page ${pages}`, publication_year: 2020 }
      ] });
    }
    return jsonResponse({ results: [] });
  };
  const service = new CitationService({
    fetch: fetchMock,
    pageSize: 2,
    maxPagesPerDirection: 2,
    maxCitedBy: 10
  });
  const result = await service.lookupPaper({ doi: '10.1000/main' });
  assert.equal(result.status, 'ok');
  assert.equal(result.citedBy.pagesFetched, 2);
  assert.equal(result.citedBy.items.length, 4);
  assert.equal(result.citedBy.truncated, true);
  assert.equal(pages, 2);
});

test('严格区分 not-found / rate-limited / network / timeout 并脱敏 API Key', async () => {
  const notFound = new CitationService({ fetch: async () => jsonResponse({}, 404) });
  assert.equal((await notFound.lookupPaper({ doi: '10.1000/missing' })).status, 'not-found');

  const rateLimited = new CitationService({ fetch: async () => jsonResponse({}, 429) });
  assert.equal((await rateLimited.lookupPaper({ doi: '10.1000/limited' })).status, 'rate-limited');

  const timeout = new CitationService({
    fetch: async () => {
      const err = new Error('aborted');
      err.name = 'TimeoutError';
      throw err;
    }
  });
  assert.equal((await timeout.lookupPaper({ doi: '10.1000/slow' })).status, 'timeout');

  const network = new CitationService({
    fetch: async (url: string) => {
      throw new Error(`connect failed ${url}`);
    },
    openalexApiKey: 'super-secret-key'
  });
  const result = await network.lookupPaper({ doi: '10.1000/net' });
  assert.equal(result.status, 'network');
  assert.ok(!String(result.error || '').includes('super-secret-key'));
  assert.match(String(result.error || ''), /\[REDACTED\]/);
});

test('Semantic Scholar 可选兜底：OpenAlex 限流时使用 S2 Key 并保持撤稿未知', async () => {
  const calls: Array<{ url: string; init: any }> = [];
  const fetchMock = async (url: string, init?: any) => {
    calls.push({ url, init });
    if (url.includes('api.openalex.org')) return jsonResponse({}, 429);
    if (url.includes('api.semanticscholar.org/graph/v1/paper/DOI:')) {
      return jsonResponse({
        paperId: 's2p1',
        title: 'S2 Paper',
        year: 2023,
        authors: [{ name: 'S. Author' }],
        venue: 'S2 Venue',
        citationCount: 9,
        externalIds: { DOI: '10.1000/s2', ArXiv: '2301.12345' },
        abstract: 'S2 abstract',
        isOpenAccess: true,
        openAccessPdf: { url: 'https://example.org/s2.pdf' }
      });
    }
    if (url.includes('/references')) {
      return jsonResponse({ data: [{ citedPaper: { paperId: 's2r1', title: 'S2 Ref', year: 2019 } }] });
    }
    if (url.includes('/citations')) {
      return jsonResponse({ data: [{ citingPaper: { paperId: 's2c1', title: 'S2 Cite', year: 2024 } }] });
    }
    if (url.includes('/recommendations/')) {
      return jsonResponse({ recommendedPapers: [{ paperId: 's2rel', title: 'S2 Related', year: 2021 }] });
    }
    return jsonResponse({}, 404);
  };
  const service = new CitationService({
    fetch: fetchMock,
    semanticScholarApiKey: 's2-secret-key'
  });
  const result = await service.lookupPaper({ doi: '10.1000/s2' });
  assert.equal(result.status, 'ok');
  assert.equal(result.source, 'semantic-scholar');
  assert.equal(result.paper?.title, 'S2 Paper');
  assert.equal(result.paper?.isRetracted, undefined);
  assert.equal(result.references.items[0].id, 's2:s2r1');
  assert.equal(result.citedBy.items[0].id, 's2:s2c1');
  assert.equal(result.related.items[0].id, 's2:s2rel');
  const s2Calls = calls.filter(c => c.url.includes('semanticscholar.org'));
  assert.ok(s2Calls.length > 0);
  assert.ok(s2Calls.every(c => c.init?.headers?.['x-api-key'] === 's2-secret-key'));
  assert.ok(s2Calls.every(c => c.init?.sensitive === true));
});

test('parseSemanticScholarPaper 映射外部 ID 与安全 PDF', () => {
  const work = parseSemanticScholarPaper({
    paperId: 'p1',
    title: 'Title',
    year: 2024,
    authors: [{ name: 'A B' }],
    externalIds: { DOI: '10.1000/x', ArXiv: '2401.00001' },
    openAccessPdf: { url: 'https://arxiv.org/pdf/2401.00001' }
  })!;
  assert.equal(work.source, 'semantic-scholar');
  assert.equal(work.doi, '10.1000/x');
  assert.equal(work.arxivId, '2401.00001');
  assert.equal(work.pdfUrl, 'https://arxiv.org/pdf/2401.00001');
  assert.equal(work.isRetracted, undefined);
});

test('parseOpenAlexWork 不把 DOI 中的数字误判为 arXiv 并覆盖有效 OA PDF', () => {
  const work = parseOpenAlexWork({
    id: 'https://openalex.org/W999',
    title: 'CVPR Paper',
    primary_location: {
      landing_page_url: 'https://doi.org/10.1109/CVPR.2012.12345',
      pdf_url: 'https://openaccess.thecvf.com/content/paper.pdf'
    },
    best_oa_location: {
      pdf_url: 'https://openaccess.thecvf.com/content/paper.pdf'
    }
  })!;
  assert.equal(work.arxivId, undefined);
  assert.equal(work.pdfUrl, 'https://openaccess.thecvf.com/content/paper.pdf');
});

test('OpenAlex 分页固定 per-page，尾页不重复拉取也不误报截断', async () => {
  const seenUrls: string[] = [];
  const fetchMock: CitationFetch = async (url) => {
    seenUrls.push(url);
    if (url.includes('/works/https://doi.org/')) {
      return jsonResponse({
        id: 'https://openalex.org/W1',
        title: 'Root',
        referenced_works: [],
        related_works: []
      });
    }
    if (url.includes('filter=cites:W1')) {
      const parsed = new URL(url);
      const page = Number(parsed.searchParams.get('page'));
      const perPage = Number(parsed.searchParams.get('per-page'));
      assert.equal(perPage, 2, '每页 per-page 必须固定为 pageSize，避免尾页偏移重叠');
      if (page === 1) {
        return jsonResponse({
          meta: { count: 3 },
          results: [
            { id: 'https://openalex.org/W10', title: 'C1', publication_year: 2021 },
            { id: 'https://openalex.org/W11', title: 'C2', publication_year: 2022 }
          ]
        });
      }
      return jsonResponse({
        meta: { count: 3 },
        results: [{ id: 'https://openalex.org/W12', title: 'C3', publication_year: 2023 }]
      });
    }
    return jsonResponse({}, 404);
  };
  const service = new CitationService({
    fetch: fetchMock,
    pageSize: 2,
    maxCitedBy: 3
  });
  const result = await service.lookupPaper({ doi: '10.1000/page-test' });
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.citedBy.items.map((w) => w.id), [
    'https://openalex.org/W10',
    'https://openalex.org/W11',
    'https://openalex.org/W12'
  ]);
  assert.equal(result.citedBy.truncated, false);
  assert.equal(seenUrls.filter((u) => u.includes('filter=cites:W1')).length, 2);
});
