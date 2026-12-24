import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DoiExtractor } from '../src/services/doiExtractor.ts';

test('提取 DOI 并去除末尾标点', () => {
  assert.equal(DoiExtractor.extractDoi('see doi: 10.1038/s41586-020-2649-2.'), '10.1038/s41586-020-2649-2');
  assert.equal(DoiExtractor.extractDoi('no doi here'), undefined);
});

test('提取并去重 ISSN', () => {
  assert.deepEqual(DoiExtractor.extractIssn('ISSN 0028-0836, 0028-0836, 1476-4687'), ['0028-0836', '1476-4687']);
});

test('normalizeDoi 规范化前缀、空白与末尾标点', () => {
  assert.equal(DoiExtractor.normalizeDoi('  doi:10.1038/s41586-020-2649-2. '), '10.1038/s41586-020-2649-2');
  assert.equal(DoiExtractor.normalizeDoi('https://doi.org/10.1038/s41586-020-2649-2'), '10.1038/s41586-020-2649-2');
  assert.equal(DoiExtractor.normalizeDoi('https://dx.doi.org/10.1000%2Fabc'), '10.1000/abc');
  assert.equal(DoiExtractor.normalizeDoi('not a doi'), undefined);
  assert.equal(DoiExtractor.normalizeDoi(''), undefined);
  assert.equal(DoiExtractor.normalizeDoi(undefined), undefined);
});

test('extractArxivId 提取新旧编号与 arxiv.org 链接', () => {
  assert.equal(DoiExtractor.extractArxivId('arXiv:2301.12345v2'), '2301.12345v2');
  assert.equal(DoiExtractor.extractArxivId('https://arxiv.org/abs/2301.12345'), '2301.12345');
  assert.equal(DoiExtractor.extractArxivId('https://arxiv.org/pdf/2301.12345v1.pdf'), '2301.12345v1');
  assert.equal(DoiExtractor.extractArxivId('arXiv:math.GT/0309136'), 'math.GT/0309136');
  assert.equal(DoiExtractor.extractArxivId('no arxiv here'), undefined);
  assert.equal(DoiExtractor.extract('doi: 10.1000/test arXiv:2301.12345').arxivId, '2301.12345');
  assert.equal(DoiExtractor.extractExplicitArxivId('https://doi.org/10.1109/CVPR.2012.12345'), undefined);
  assert.equal(DoiExtractor.extractArxivId('https://doi.org/10.1109/CVPR.2012.12345'), undefined);
  assert.equal(DoiExtractor.normalizeDoi('10.1016/S0140-6736(00)02000-0'), '10.1016/S0140-6736(00)02000-0');
  assert.equal(DoiExtractor.normalizeDoi('(10.1016/S0140-6736(00)02000-0)'), '10.1016/S0140-6736(00)02000-0');
});
