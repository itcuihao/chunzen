import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RetractionWatchService,
  buildNeutralPubPeerUrl,
  buildRetractionWatchIndexFromCsv,
  classifyRetractionNature,
  forEachCsvRow,
  normalizeRetractionDoi,
  parseCsvRows
} from '../src/services/retractionWatchService';

test('normalizeRetractionDoi strictly validates DOI format and ignores invalid values', () => {
  assert.equal(normalizeRetractionDoi('https://doi.org/10.1000/XYZ'), '10.1000/xyz');
  assert.equal(normalizeRetractionDoi('DOI: 10.1000/abc '), '10.1000/abc');
  assert.equal(normalizeRetractionDoi('unavailable'), undefined);
  assert.equal(normalizeRetractionDoi('not-a-doi'), undefined);
  assert.equal(normalizeRetractionDoi(''), undefined);
});

test('classifyRetractionNature uses strict allowlist and never defaults unknown values to retracted', () => {
  assert.equal(classifyRetractionNature('Retraction'), 'retracted');
  assert.equal(classifyRetractionNature('Expression of concern'), 'expression-of-concern');
  assert.equal(classifyRetractionNature('Correction'), 'corrected');
  assert.equal(classifyRetractionNature('Erratum'), 'corrected');
  assert.equal(classifyRetractionNature('Corrigendum'), 'corrected');
  assert.equal(classifyRetractionNature('Reinstatement'), 'corrected');
  assert.equal(classifyRetractionNature('Retraction and Reinstatement'), 'corrected');
  assert.equal(classifyRetractionNature(''), null);
  assert.equal(classifyRetractionNature('Published'), null);
  assert.equal(classifyRetractionNature('Unknown status'), null);
});

test('parseCsvRows handles quoted fields and rejects dangling unclosed quote at EOF', () => {
  const rows = parseCsvRows('Record ID,Title,Reason\r\n1,"Hello, ""world""",Dup\n2,Plain,Error');
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[1], ['1', 'Hello, "world"', 'Dup']);

  const collected: string[][] = [];
  forEachCsvRow('A,B\n1,2\n3,"unclosed', (r) => collected.push(r));
  assert.equal(collected.length, 2);
});

test('buildRetractionWatchIndexFromCsv rejects generic CSV without OriginalPaperDOI and RetractionNature', () => {
  const genericCsv = 'doi,title\n10.1038/clean1,"A completely normal paper"\n';
  const snapshot = buildRetractionWatchIndexFromCsv(genericCsv, 'generic.csv');
  assert.equal(Object.keys(snapshot.entries).length, 0);

  const missingNatureCsv = 'OriginalPaperDOI,Title\n10.1038/clean2,"No nature column"\n';
  assert.equal(Object.keys(buildRetractionWatchIndexFromCsv(missingNatureCsv).entries).length, 0);
});

test('buildRetractionWatchIndexFromCsv keeps highest severity for duplicate DOIs and skips unknown natures', () => {
  const csv = [
    'Record ID,Title,Journal,OriginalPaperDOI,RetractionNature,Reason,RetractionDate',
    '1,"Paper A",Nature,https://doi.org/10.1038/test1,Correction,Typo,2024-01-01',
    '2,"Paper A",Nature,10.1038/TEST1,Retraction,"Data issues",2024-06-01',
    '3,"Paper B",Cell,10.1016/test2,Expression of concern,Review,2024-03-01',
    '4,"Paper C",Science,10.1126/test3,Erratum,Figure label,2024-02-01',
    '5,"Paper D",PNAS,10.1073/test4,UnrecognizedNote,Other,2024-02-02'
  ].join('\n');

  const snapshot = buildRetractionWatchIndexFromCsv(csv, 'rw.csv', 12345);
  const service = new RetractionWatchService();
  service.loadSnapshot(snapshot);

  const meta = service.getMeta();
  assert.equal(meta.loaded, true);
  assert.equal(meta.entryCount, 3);
  assert.equal(meta.retractedCount, 1);
  assert.equal(meta.concernCount, 1);
  assert.equal(meta.correctedCount, 1);

  assert.equal(service.lookup('10.1038/test1').status, 'retracted');
  assert.equal(service.lookup('10.1016/test2').status, 'expression-of-concern');
  assert.equal(service.lookup('10.1126/test3').status, 'corrected');
  assert.equal(service.lookup('10.1073/test4').status, 'clear');
  assert.equal(service.lookup('10.9999/clean').status, 'clear');
  assert.equal(service.lookup(undefined).status, 'unknown');
});

test('lookup returns unknown when no index is loaded', () => {
  const service = new RetractionWatchService();
  assert.equal(service.getMeta().loaded, false);
  assert.equal(service.lookup('10.1038/test1').status, 'unknown');
});

test('buildNeutralPubPeerUrl creates neutral HTTPS search link', () => {
  assert.equal(
    buildNeutralPubPeerUrl({ doi: 'https://doi.org/10.1038/ABC' }),
    'https://pubpeer.com/search?q=10.1038%2Fabc'
  );
  assert.equal(
    buildNeutralPubPeerUrl({ title: 'A clean neutral paper title' }),
    'https://pubpeer.com/search?q=A%20clean%20neutral%20paper%20title'
  );
  assert.equal(buildNeutralPubPeerUrl({ title: 'short' }), undefined);
});

test('recover after malformed quotes and preserve valid multiline fields', () => {
  const csv = [
    'OriginalPaperDOI,RetractionNature,Title',
    '10.1000/a,Correction,"two\nlines"',
    '10.1000/b,Retraction,"bad"tail',
    '10.1000/c,Retraction,"unclosed',
    '10.1000/d,Erratum,Valid'
  ].join('\n');
  const { entries } = buildRetractionWatchIndexFromCsv(csv);
  assert.deepEqual(Object.keys(entries), ['10.1000/a', '10.1000/d']);
  assert.equal(entries['10.1000/a'].title, 'two\nlines');
});

test('notice DOI never substitutes for an absent paper DOI', () => {
  for (const csv of [
    'RetractionDOI,RetractionNature\n10.1000/notice,Retraction',
    'OriginalPaperDOI,RetractionDOI,RetractionNature\n,10.1000/notice,Retraction'
  ]) {
    assert.deepEqual(buildRetractionWatchIndexFromCsv(csv).entries, {});
  }
});
