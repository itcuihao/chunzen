import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCitationKeys, convertSupTagsToUnicode, isSuperscriptCitation, parseAuthorYearCitations } from '../src/utils/academicHelper.ts';

test('parseCitationKeys 展开范围与列表', () => {
  assert.deepEqual(parseCitationKeys('1-3'), ['1', '2', '3']);
  assert.deepEqual(parseCitationKeys('1,4'), ['1', '4']);
  assert.deepEqual(parseCitationKeys('¹⁻³'), ['1', '2', '3']);
});

test('convertSupTagsToUnicode 仅转换引用型 sup', () => {
  assert.equal(convertSupTagsToUnicode('word<sup>1,2</sup>'), 'word¹,²');
  assert.equal(convertSupTagsToUnicode('x<sup>n</sup>'), 'x<sup>n</sup>');
});

test('isSuperscriptCitation', () => {
  assert.equal(isSuperscriptCitation('¹,²'), true);
  assert.equal(isSuperscriptCitation('12'), false);
});

test('parseAuthorYearCitations 解析单作者与多年份复合引用', () => {
  const single = parseAuthorYearCitations('Smith et al., 2020');
  assert.equal(single.length, 1);
  assert.equal(single[0].key, 'smith-2020');

  const multiYears = parseAuthorYearCitations('Smith et al., 2020, 2021');
  assert.equal(multiYears.length, 2);
  assert.equal(multiYears[0].key, 'smith-2020');
  assert.equal(multiYears[1].key, 'smith-2021');

  const letterSuffix = parseAuthorYearCitations('Doe, 2020a, b');
  assert.equal(letterSuffix.length, 2);
  assert.equal(letterSuffix[0].key, 'doe-2020a');
  assert.equal(letterSuffix[1].key, 'doe-2020b');

  // 后缀必须绑定紧邻年份而非最后一个年份，且不误匹配普通单字母词或 "p. 12"
  const multiYearSuffix = parseAuthorYearCitations('Smith, 2019a, b, 2020');
  assert.deepEqual(multiYearSuffix.map(c => c.key), ['smith-2019a', 'smith-2019b', 'smith-2020']);

  const withPage = parseAuthorYearCitations('Smith, 2020, p. 12');
  assert.deepEqual(withPage.map(c => c.key), ['smith-2020']);

  // 支持 narrative 格式 "Dobie et al. (2019)" 与 "&" 双作者
  const narrative = parseAuthorYearCitations('Dobie et al. (2019)');
  assert.deepEqual(narrative.map(c => c.key), ['dobie-2019']);
  const ampersand = parseAuthorYearCitations('Lee & Kim, 2021');
  assert.deepEqual(ampersand.map(c => c.key), ['lee-2021']);
});

test('parseCitationKeys 对超大范围展开有界保护', () => {
  const keys = parseCitationKeys('1-99999999');
  assert.ok(keys.length <= 500);
  const many = parseCitationKeys('1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,1-3');
  assert.ok(many.length <= 500);
  assert.deepEqual(parseCitationKeys('1-3, 5'), ['1', '2', '3', '5']);
});
