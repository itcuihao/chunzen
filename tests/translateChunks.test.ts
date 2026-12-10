import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chunkTextForTranslate,
  splitIntoSentencesForChunk,
  MAX_CHUNK_BYTES
} from '../src/services/translateChunks.ts';

test('短文本单块返回原文', () => {
  const text = 'Cancer research advances. Another sentence follows.';
  assert.deepEqual(chunkTextForTranslate(text), [text]);
});

test('分块拼接后与原文完全一致（不丢字符）', () => {
  const text = ('Sentence number one about cancer research. ').repeat(300); // ~12.9KB
  const chunks = chunkTextForTranslate(text, 2000);
  assert.ok(chunks.length > 1);
  assert.equal(chunks.join(''), text);
  for (const c of chunks) {
    assert.ok(Buffer.byteLength(c, 'utf8') <= 2000, `块超限: ${Buffer.byteLength(c)}`);
  }
});

test('块边界落在句末，不切断句子', () => {
  const text = 'First sentence here. Second sentence here. Third sentence here. '.repeat(50);
  const chunks = chunkTextForTranslate(text, 500);
  for (const c of chunks) {
    // 每块以句末标点+空白结尾（最后一块也是，因为源文本以空格结尾）
    assert.match(c, /\.\s*$/);
  }
});

test('占位符 token 不被从中间切开', () => {
  const text = ('Research shows [[CZNUM_12]] evidence. More text follows here. ').repeat(100);
  const chunks = chunkTextForTranslate(text, 300);
  assert.equal(chunks.join(''), text);
  for (const c of chunks) {
    // 不允许出现残缺占位符：[[ 开头但没有 ]] 收尾，或裸 CZNUM_ 无包裹
    const opens = (c.match(/\[\[/g) || []).length;
    const closes = (c.match(/\]\]/g) || []).length;
    assert.equal(opens, closes, `占位符被切开: ${c.slice(-40)}`);
  }
});

test('单句超限按字符硬切且不丢字符、不拆占位符', () => {
  const giant = 'word '.repeat(600) + '[[CZDOI_3]]' + ' tail'.repeat(600); // 单"句"无句号 ~6KB
  const chunks = chunkTextForTranslate(giant, 1000);
  assert.ok(chunks.length > 1);
  assert.equal(chunks.join(''), giant);
  for (const c of chunks) {
    assert.ok(Buffer.byteLength(c, 'utf8') <= 1000);
    const opens = (c.match(/\[\[/g) || []).length;
    const closes = (c.match(/\]\]/g) || []).length;
    assert.equal(opens, closes);
  }
});

test('学术缩写不导致误切分（et al. / Fig. / 首字母）', () => {
  const sents = splitIntoSentencesForChunk('Guarnerio et al. described it. See Fig. 2a for details.');
  assert.equal(sents.length, 2);
  assert.match(sents[0], /et al\. described/);
});

test('中文句末标点也能作为块边界', () => {
  const text = '这是第一句话。这是第二句话。'.repeat(200);
  const chunks = chunkTextForTranslate(text, 1000);
  assert.equal(chunks.join(''), text);
  for (const c of chunks) {
    assert.ok(Buffer.byteLength(c, 'utf8') <= 1000);
    assert.match(c, /。$/);
  }
});

test('默认阈值下 32KB 文本会被分块（防百度静默截断）', () => {
  const text = ('Cancer research has advanced rapidly in recent decades. ').repeat(600); // ~33.6KB
  assert.ok(Buffer.byteLength(text) > 30000);
  const chunks = chunkTextForTranslate(text);
  assert.ok(chunks.length >= 6);
  assert.equal(chunks.join(''), text);
  for (const c of chunks) {
    assert.ok(Buffer.byteLength(c, 'utf8') <= MAX_CHUNK_BYTES);
  }
});