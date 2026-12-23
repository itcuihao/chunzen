import { test } from 'node:test';
import assert from 'node:assert/strict';
import { joinTranslatedChunks } from '../src/services/engines/targetLanguages.ts';

test('joinTranslatedChunks: 中文/繁体/日文句末标点后不补空格', () => {
  assert.equal(joinTranslatedChunks(['第一句。', '第二句。'], 'zh-CN'), '第一句。第二句。');
  assert.equal(joinTranslatedChunks(['第一句。', '第二句！'], 'zh-TW'), '第一句。第二句！');
  assert.equal(joinTranslatedChunks(['一文目。', '二文目。'], 'ja'), '一文目。二文目。');
  assert.equal(joinTranslatedChunks(['第一句，', '第二句。'], 'zh-CN'), '第一句， 第二句。');
});

test('joinTranslatedChunks: 西文与韩文补空格且不产生重复空格', () => {
  assert.equal(joinTranslatedChunks(['First sentence.', 'Second sentence.'], 'en'), 'First sentence. Second sentence.');
  assert.equal(joinTranslatedChunks(['Première phrase.', 'Deuxième phrase.'], 'fr'), 'Première phrase. Deuxième phrase.');
  assert.equal(joinTranslatedChunks(['Erster Satz.', 'Zweiter Satz.'], 'de'), 'Erster Satz. Zweiter Satz.');
  assert.equal(joinTranslatedChunks(['Primera frase.', 'Segunda frase.'], 'es'), 'Primera frase. Segunda frase.');
  assert.equal(joinTranslatedChunks(['첫 문장.', '둘째 문장.'], 'ko'), '첫 문장. 둘째 문장.');
  assert.equal(joinTranslatedChunks(['First. ', ' Second.'], 'en'), 'First. Second.');
});

test('joinTranslatedChunks: 下一块以标点开头时不额外补空格', () => {
  assert.equal(joinTranslatedChunks(['First', ', second.'], 'en'), 'First, second.');
  assert.equal(joinTranslatedChunks(['Première', '; ensuite.'], 'fr'), 'Première; ensuite.');
});

test('joinTranslatedChunks: 不丢非空白字符', () => {
  const parts = ['Alpha beta', 'gamma delta', 'epsilon'];
  const joined = joinTranslatedChunks(parts, 'en');
  assert.equal(joined.replace(/\s+/g, ''), parts.join('').replace(/\s+/g, ''));
});
