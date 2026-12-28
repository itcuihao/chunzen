import test from 'node:test';
import assert from 'node:assert/strict';
import { formatTopicDisplay, formatWatchDisplay } from '../src/webviews/home/topicFormat';

test('watch labels take priority while keyword previews keep phrase boundaries', () => {
  const query = 'Brassica napus boron deficiency brassinosteroid jasmonic acid';
  const keywords = ['Brassica napus', 'boron deficiency', 'brassinosteroid', 'jasmonic acid'];
  assert.deepEqual(formatWatchDisplay({ query, label: ' 油菜缺硼 ', keywords }), {
    shortTitle: '油菜缺硼', chips: ['Brassica napus', 'boron deficiency'],
    overflow: 2, isLong: true, hasLabel: true,
  });
  assert.deepEqual(formatWatchDisplay({ query, label: ' ', keywords }), {
    shortTitle: 'Brassica napus', chips: ['boron deficiency', 'brassinosteroid'],
    overflow: 1, isLong: true, hasLabel: false,
  });
  assert.deepEqual(formatWatchDisplay({ query, label: '缺硼' }), {
    ...formatTopicDisplay(query), shortTitle: '缺硼', hasLabel: true,
  });
  assert.deepEqual(formatWatchDisplay({ query: 'Boron', label: '硼', keywords: ['Boron'] }).chips, ['Boron']);
});

test('legacy watches and single keywords keep the query formatter unchanged', () => {
  for (const query of ['RNA', 'long topic with enough words to trigger a preview']) {
    const expected = { ...formatTopicDisplay(query), hasLabel: false };
    assert.deepEqual(formatWatchDisplay({ query }), expected);
    assert.deepEqual(formatWatchDisplay({ query, keywords: ['different'] }), expected);
  }
});

test('short topics normalize whitespace and keep the inclusive 36 character boundary', () => {
  assert.deepEqual(formatTopicDisplay('  RNA  \n sequencing '), {
    shortTitle: 'RNA sequencing', chips: [], overflow: 0, isLong: false
  });
  assert.equal(formatTopicDisplay('a'.repeat(36)).isLong, false);
});

test('a long topic previews two additional keywords and counts only hidden words', () => {
  const query = 'DPT cancer-associated fibroblasts intrahepatic cholangiocarcinoma myofibroblasts liver homeostasis single-cell RNA sequencing';
  assert.deepEqual(formatTopicDisplay(query), {
    shortTitle: 'DPT cancer-associated', chips: ['fibroblasts', 'intrahepatic'], overflow: 7, isLong: true
  });
  const long = formatTopicDisplay('gene expression cholangiocarcinoma myofibroblasts');
  assert.deepEqual(long.chips, ['cholangiocarcin…', 'myofibroblasts']);
  assert.equal(long.overflow, 0);
});

test('Chinese topics retain meaningful text and truncate without splitting Unicode characters', () => {
  assert.equal(formatTopicDisplay('  肝癌　 单细胞测序 ').shortTitle, '肝癌 单细胞测序');
  const text = '肝'.repeat(30) + '𠀀' + '胆管癌分子机制研究';
  assert.deepEqual(formatTopicDisplay(text), {
    shortTitle: '肝'.repeat(30) + '𠀀…', chips: [], overflow: 0, isLong: true
  });
});

test('empty topics have no preview or unreadable placeholder', () => {
  for (const query of ['', '  \n\t ']) {
    assert.deepEqual(formatTopicDisplay(query), { shortTitle: '', chips: [], overflow: 0, isLong: false });
  }
});
