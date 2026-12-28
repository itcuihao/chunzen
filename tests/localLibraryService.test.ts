import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { scanLibrary, recordDownloadedPaper, findLocalMatch } from '../src/services/localLibraryService';
import type { TopicPaper } from '../src/types/models';

test('sidecar preserves concurrent downloads, joins URI triage and respects scan depth', async t => {
  const root = await mkdtemp(join(tmpdir(), 'chunzen-library-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'topic/sub/deep'), { recursive: true });
  await mkdir(join(root, '.hidden'));
  const names = ['a b.pdf', 'topic/B.PDF', 'topic/sub/C.pdf', 'topic/sub/deep/D.pdf', '.hidden/e.pdf', '.x.pdf', 'f.pdf.part'];
  for (const name of names) await writeFile(join(root, name), 'data');
  const a = join(root, names[0]);
  const b = join(root, names[1]);
  await Promise.all([
    recordDownloadedPaper(root, { filePath: a, title: 'A', authors: ['Ada'], venue: 'Journal', doi: 'https://doi.org/10.1234/ABC' }),
    recordDownloadedPaper(root, { filePath: b, title: 'B', arxivId: 'arXiv:2301.12345v3' }),
    recordDownloadedPaper(root, { filePath: a, title: 'Updated', lastOpenedAt: 1 })
  ]);
  const { entries, folderCounts } = await scanLibrary(root, [
    { pdfUri: pathToFileURL(a).href, decision: 'skim', comment: 'note', skims: {}, updatedAt: 1 },
    { pdfUri: b, decision: 'skip', comment: '', skims: {}, updatedAt: 2 }
  ]);
  assert.equal(entries.length, 3);
  assert.deepEqual(folderCounts, { topic: 2 });
  const paper: TopicPaper = { id: 'p', title: 'C', authors: [], sources: [], retractionStatus: 'unknown' };
  const match = findLocalMatch({ ...paper, doi: '10.1234/abc' }, entries);
  assert.equal(findLocalMatch({ ...paper, fileName: 'a b.pdf', doi: '10.1234/other' }, entries), undefined);
  assert.equal(findLocalMatch({ ...paper, fileName: 'B.PDF', arxivId: '2401.12345' }, entries), undefined);
  assert.equal(findLocalMatch({ ...paper, fileName: 'C.pdf' }, [...entries, ...entries]), undefined);
  assert.equal(match?.title, 'Updated');
  assert.deepEqual(match?.authors, ['Ada']);
  assert.equal(match?.venue, 'Journal');
  assert.equal(match?.decision, 'skim');
  assert.equal(match?.comment, 'note');
  assert.equal(findLocalMatch({ ...paper, arxivId: '2301.12345' }, entries)?.decision, 'skip');
  assert.equal(findLocalMatch(paper, entries, '{shortTitle}.pdf')?.title, 'C');
  assert.equal(findLocalMatch(paper, entries), undefined);
  await assert.rejects(recordDownloadedPaper(root, { filePath: join(root, '../escape.pdf'), title: 'Outside' }));
});

test('a broken sidecar never hides PDFs or gets overwritten during an upsert', async t => {
  const root = await mkdtemp(join(tmpdir(), 'chunzen-library-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const index = join(root, '.chunzen-library.json');
  const filePath = join(root, 'paper.pdf');
  await writeFile(index, '{');
  await writeFile(filePath, 'data');
  assert.equal((await scanLibrary(root)).entries.length, 1);
  await assert.rejects(recordDownloadedPaper(root, { filePath, title: 'New' }));
  assert.equal(await readFile(index, 'utf8'), '{');
});
