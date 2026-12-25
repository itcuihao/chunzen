import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  backfillFingerprint,
  deleteHighlight,
  filterOutHighlightsForPdf,
  isHighlightForPdf,
  matchHighlights,
  updateHighlightColor,
  updateHighlightNote,
  upsertHighlight,
} from '../src/services/highlightMatcher.ts';
import type { SelectionHighlight } from '../src/types/models.ts';
import type { AddHighlightMessage } from '../src/types/messages.ts';

function makeHighlight(overrides: Partial<SelectionHighlight>): SelectionHighlight {
  return {
    id: 'h1',
    pdfUri: 'file:///dir/paper.pdf',
    pageNumber: 1,
    paragraphId: 'p1',
    text: 'Sample quote',
    color: 'yellow',
    createdAt: 1000,
    ...overrides,
  };
}

test('指纹匹配优先且支持移动文件后跨 URI 命中', () => {
  const moved = makeHighlight({
    id: 'h-moved',
    pdfUri: 'file:///old/paper.pdf',
    pdfFingerprint: 'fp-123',
    note: 'Important',
  });
  const other = makeHighlight({
    id: 'h-other',
    pdfUri: 'file:///new/other.pdf',
    pdfFingerprint: 'fp-999',
  });

  const matched = matchHighlights([moved, other], 'fp-123', 'file:///new/paper.pdf');
  assert.equal(matched.length, 1);
  assert.equal(matched[0].id, 'h-moved');
  assert.equal(matched[0].note, 'Important');
});

test('双方指纹不同时即使 pdfUri 相同也必须排除', () => {
  const samePathDifferentFile = makeHighlight({
    id: 'h-conflict',
    pdfUri: 'file:///same/paper.pdf',
    pdfFingerprint: 'fp-old-file',
  });
  const matched = matchHighlights([samePathDifferentFile], 'fp-new-file', 'file:///same/paper.pdf');
  assert.equal(matched.length, 0);
});

test('已知指纹时兼容命中无指纹旧数据，并按 id 去重优先保留指纹记录', () => {
  const legacy = makeHighlight({
    id: 'h-dup',
    pdfUri: 'file:///paper.pdf',
    note: 'legacy note',
  });
  const fingerprinted = makeHighlight({
    id: 'h-dup',
    pdfUri: 'file:///moved/paper.pdf',
    pdfFingerprint: 'fp-abc',
    note: 'fp note',
  });
  const legacyUnique = makeHighlight({
    id: 'h-legacy-only',
    pdfUri: 'file:///paper.pdf',
    text: 'Same text different id',
  });
  const fpUnique = makeHighlight({
    id: 'h-fp-only',
    pdfUri: 'file:///other.pdf',
    pdfFingerprint: 'fp-abc',
    text: 'Same text different id',
  });

  const matched = matchHighlights(
    [legacy, fingerprinted, legacyUnique, fpUnique],
    'fp-abc',
    'file:///paper.pdf'
  );
  assert.deepEqual(
    matched.map(h => h.id),
    ['h-dup', 'h-fp-only', 'h-legacy-only']
  );
  assert.equal(matched[0].note, 'fp note');
});

test('无当前指纹时退化为按 pdfUri 匹配且不误匹配其他 URI', () => {
  const a = makeHighlight({ id: 'a', pdfUri: 'file:///a.pdf', pdfFingerprint: 'fp-a' });
  const b = makeHighlight({ id: 'b', pdfUri: 'file:///b.pdf' });

  const matched = matchHighlights([a, b], undefined, 'file:///a.pdf');
  assert.deepEqual(matched.map(h => h.id), ['a']);
});

test('backfillFingerprint 仅复制并回填命中旧记录，不修改输入，且具备幂等性', () => {
  const legacy = makeHighlight({
    id: 'h-legacy',
    pdfUri: 'file:///paper.pdf',
    note: 'keep note',
    color: 'green',
    createdAt: 42,
  });
  const existingFp = makeHighlight({
    id: 'h-fp',
    pdfUri: 'file:///paper.pdf',
    pdfFingerprint: 'fp-other',
  });
  const otherUri = makeHighlight({
    id: 'h-other',
    pdfUri: 'file:///other.pdf',
  });
  const input = [legacy, existingFp, otherUri];

  const first = backfillFingerprint(input, 'fp-new', 'file:///paper.pdf');
  assert.equal(first.changed, true);
  assert.equal(legacy.pdfFingerprint, undefined);
  assert.equal(first.items[0].pdfFingerprint, 'fp-new');
  assert.equal(first.items[0].pdfUri, 'file:///paper.pdf');
  assert.equal(first.items[0].note, 'keep note');
  assert.equal(first.items[0].color, 'green');
  assert.equal(first.items[0].createdAt, 42);
  // 指纹冲突记录与其他文档记录保持不变
  assert.equal(first.items[1].pdfFingerprint, 'fp-other');
  assert.equal(first.items[2].pdfFingerprint, undefined);

  // 幂等
  const second = backfillFingerprint(first.items, 'fp-new', 'file:///paper.pdf');
  assert.equal(second.changed, false);

  // 空指纹不触发回填
  const empty = backfillFingerprint(input, '   ', 'file:///paper.pdf');
  assert.equal(empty.changed, false);
});

test('回归：同 id 旧 URI 记录排在精确指纹记录之前时，backfillFingerprint 后 matchHighlights 仍保留原精确记录且二次读取一致', () => {
  const legacyFirst = makeHighlight({
    id: 'h-same-id',
    pdfUri: 'file:///paper.pdf',
    note: 'legacy note',
    color: 'yellow',
  });
  const exactSecond = makeHighlight({
    id: 'h-same-id',
    pdfUri: 'file:///moved/paper.pdf',
    pdfFingerprint: 'fp-exact',
    note: 'exact note',
    color: 'blue',
  });
  const input = [legacyFirst, exactSecond];

  // 第一次 getForPdf 调用顺序：先 backfillFingerprint，再 matchHighlights
  const firstBackfill = backfillFingerprint(input, 'fp-exact', 'file:///paper.pdf');
  assert.equal(firstBackfill.changed, false);
  assert.equal(firstBackfill.items[0].pdfFingerprint, undefined);

  const firstMatched = matchHighlights(firstBackfill.items, 'fp-exact', 'file:///paper.pdf');
  assert.equal(firstMatched.length, 1);
  assert.equal(firstMatched[0].note, 'exact note');
  assert.equal(firstMatched[0].color, 'blue');

  // 第二次读取结果完全一致
  const secondBackfill = backfillFingerprint(firstBackfill.items, 'fp-exact', 'file:///paper.pdf');
  assert.equal(secondBackfill.changed, false);
  const secondMatched = matchHighlights(secondBackfill.items, 'fp-exact', 'file:///paper.pdf');
  assert.deepEqual(secondMatched, firstMatched);
});

test('filterOutHighlightsForPdf 与 isHighlightForPdf 按记录自身归属过滤，不同指纹重复 id 不会误删', () => {
  const docA = makeHighlight({
    id: 'dup-id',
    pdfUri: 'file:///same-path.pdf',
    pdfFingerprint: 'fp-a',
    note: 'doc A',
  });
  const docB = makeHighlight({
    id: 'dup-id',
    pdfUri: 'file:///same-path.pdf',
    pdfFingerprint: 'fp-b',
    note: 'doc B',
  });
  const legacyA = makeHighlight({
    id: 'legacy-id',
    pdfUri: 'file:///same-path.pdf',
    note: 'legacy A',
  });
  const other = makeHighlight({
    id: 'other-id',
    pdfUri: 'file:///other.pdf',
    note: 'other doc',
  });

  assert.equal(isHighlightForPdf(docA, 'fp-a', 'file:///same-path.pdf'), true);
  assert.equal(isHighlightForPdf(docB, 'fp-a', 'file:///same-path.pdf'), false);
  assert.equal(isHighlightForPdf(legacyA, 'fp-a', 'file:///same-path.pdf'), true);
  assert.equal(isHighlightForPdf(other, 'fp-a', 'file:///same-path.pdf'), false);

  const remaining = filterOutHighlightsForPdf(
    [docA, docB, legacyA, other],
    'fp-a',
    'file:///same-path.pdf'
  );
  assert.deepEqual(
    remaining.map(h => h.note),
    ['doc B', 'other doc']
  );
});

test('跨文档同 ID 的增、改、删按 (id, pdfFingerprint, pdfUri) 隔离互不影响', () => {
  const docA = makeHighlight({
    id: 'shared-id',
    pdfUri: 'file:///a.pdf',
    pdfFingerprint: 'fp-a',
    text: 'Doc A quote',
    color: 'yellow',
    note: 'A note',
  });
  const docB = makeHighlight({
    id: 'shared-id',
    pdfUri: 'file:///b.pdf',
    pdfFingerprint: 'fp-b',
    text: 'Doc B quote',
    color: 'green',
    note: 'B note',
  });
  const initial = [docA];

  // add / upsert：不同文档相同 id 应新增而非覆盖文档 A 或其指纹
  const afterAddB = upsertHighlight(initial, docB);
  assert.equal(afterAddB.items.length, 2);
  assert.equal(afterAddB.items[0].pdfFingerprint, 'fp-a');
  assert.equal(afterAddB.items[0].note, 'A note');
  assert.equal(afterAddB.items[1].pdfFingerprint, 'fp-b');
  assert.equal(afterAddB.items[1].note, 'B note');

  // add / upsert：同归属文档更新且空指纹不覆盖已有指纹
  const afterUpdateA = upsertHighlight(afterAddB.items, makeHighlight({
    id: 'shared-id',
    pdfUri: 'file:///a.pdf',
    pdfFingerprint: '   ',
    text: 'Doc A updated',
    color: 'blue',
    note: 'A note updated',
  }));
  assert.equal(afterUpdateA.items.length, 2);
  assert.equal(afterUpdateA.items[0].pdfFingerprint, 'fp-a');
  assert.equal(afterUpdateA.items[0].text, 'Doc A updated');
  assert.equal(afterUpdateA.items[1].text, 'Doc B quote');

  // updateNote：仅更新归属文档 A 的记录
  const afterNoteA = updateHighlightNote(afterUpdateA.items, 'shared-id', 'A note v2', 'file:///a.pdf', 'fp-a');
  assert.equal(afterNoteA.changed, true);
  assert.equal(afterNoteA.items[0].note, 'A note v2');
  assert.equal(afterNoteA.items[1].note, 'B note');

  // updateColor：仅更新归属文档 B 的记录
  const afterColorB = updateHighlightColor(afterNoteA.items, 'shared-id', 'purple', 'file:///b.pdf', 'fp-b');
  assert.equal(afterColorB.changed, true);
  assert.equal(afterColorB.items[0].color, 'blue');
  assert.equal(afterColorB.items[1].color, 'purple');

  // delete：仅删除归属文档 A 的记录
  const afterDeleteA = deleteHighlight(afterColorB.items, 'shared-id', 'file:///a.pdf', 'fp-a');
  assert.equal(afterDeleteA.changed, true);
  assert.equal(afterDeleteA.items.length, 1);
  assert.equal(afterDeleteA.items[0].pdfFingerprint, 'fp-b');
  assert.equal(afterDeleteA.items[0].note, 'B note');

  // 向后兼容：不传 pdfUri 时仍按 id 操作
  const compatNote = updateHighlightNote(afterColorB.items, 'shared-id', 'compat note');
  assert.equal(compatNote.changed, true);
  assert.equal(compatNote.items[0].note, 'compat note');
  assert.equal(compatNote.items[1].note, 'compat note');

  const compatDelete = deleteHighlight(afterColorB.items, 'shared-id');
  assert.equal(compatDelete.changed, true);
  assert.equal(compatDelete.items.length, 0);

  // 原输入未被修改
  assert.equal(initial.length, 1);
  assert.equal(initial[0].note, 'A note');
});

test('同路径不同指纹同 ID 的增、改、删严格隔离', () => {
  const fileV1 = makeHighlight({
    id: 'dup-id',
    pdfUri: 'file:///same/paper.pdf',
    pdfFingerprint: 'fp-v1',
    note: 'v1',
    color: 'yellow',
  });
  const fileV2 = makeHighlight({
    id: 'dup-id',
    pdfUri: 'file:///same/paper.pdf',
    pdfFingerprint: 'fp-v2',
    note: 'v2',
    color: 'green',
  });

  const both = upsertHighlight([fileV1], fileV2).items;
  assert.equal(both.length, 2);

  const noted = updateHighlightNote(both, 'dup-id', 'v1-edited', 'file:///same/paper.pdf', 'fp-v1').items;
  assert.equal(noted[0].note, 'v1-edited');
  assert.equal(noted[1].note, 'v2');

  const remaining = deleteHighlight(noted, 'dup-id', 'file:///same/paper.pdf', 'fp-v1').items;
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].pdfFingerprint, 'fp-v2');
});

test('upsertHighlight 严格遵循指纹优先：同 ID 旧 URI 记录排在精确指纹记录之前时仍更新精确记录', () => {
  const legacyFirst = makeHighlight({
    id: 'h-same-id',
    pdfUri: 'file:///paper.pdf',
    note: 'legacy note',
    color: 'yellow',
  });
  const exactSecond = makeHighlight({
    id: 'h-same-id',
    pdfUri: 'file:///moved/paper.pdf',
    pdfFingerprint: 'fp-exact',
    note: 'exact note',
    color: 'blue',
  });
  const input = [legacyFirst, exactSecond];

  const result = upsertHighlight(
    input,
    makeHighlight({
      id: 'h-same-id',
      pdfUri: 'file:///paper.pdf',
      pdfFingerprint: 'fp-exact',
      note: 'updated exact note',
      color: 'green',
    })
  );

  assert.equal(result.changed, true);
  const { items, saved } = result;
  assert.equal(items.length, 2);
  // 旧 URI 记录保持原样，不会被覆盖为重复指纹
  assert.equal(items[0].pdfFingerprint, undefined);
  assert.equal(items[0].note, 'legacy note');
  assert.equal(items[0].color, 'yellow');
  // 精确指纹记录被原地更新
  assert.equal(items[1].pdfFingerprint, 'fp-exact');
  assert.equal(items[1].note, 'updated exact note');
  assert.equal(items[1].color, 'green');
  assert.equal(saved.note, 'updated exact note');
  // 原输入未被修改
  assert.equal(exactSecond.note, 'exact note');
});

test('当前指纹缺失时拒绝同 URI 同 ID 的冲突指纹及混合旧记录写入', () => {
  const first = makeHighlight({ pdfFingerprint: 'fp-a' });
  const { id, pdfUri } = first;
  for (const pdfFingerprint of ['fp-b', undefined, 'fp-a']) {
    const all = [first, makeHighlight({ pdfFingerprint })];
    const snapshot = all.map(item => ({ ...item }));
    for (const result of [
      upsertHighlight(all, makeHighlight({ note: '新批注' })),
      deleteHighlight(all, id, pdfUri),
      updateHighlightNote(all, id, '新批注', pdfUri),
      updateHighlightColor(all, id, 'blue', pdfUri, '  '),
    ]) {
      assert.equal(result.changed, false);
      assert.equal(result.items, all);
      assert.deepEqual(result.items, snapshot);
    }
  }
});

test('当前指纹缺失时仍可写入唯一候选及无冲突的纯旧记录', () => {
  const first = makeHighlight({ pdfFingerprint: 'fp-a' });
  const { id, pdfUri } = first;
  const other = makeHighlight({ pdfUri: 'file:///other.pdf', pdfFingerprint: 'fp-b' });
  const unrelated = makeHighlight({ id: 'other', pdfFingerprint: 'fp-b' });
  const all = [first, other, unrelated];
  assert.deepEqual(deleteHighlight(all, id, pdfUri).items, [other, unrelated]);
  assert.deepEqual(updateHighlightNote(all, id, '新批注', pdfUri).items, [
    { ...first, note: '新批注' }, other, unrelated,
  ]);
  const legacy = [makeHighlight({}), makeHighlight({ pdfFingerprint: '  ' })];
  assert.deepEqual(updateHighlightColor(legacy, id, 'blue', pdfUri).items,
    legacy.map(item => ({ ...item, color: 'blue' })));
});

test('批注、改色和删除只作用于所有同 ID 精确指纹记录，保留同 URI 旧记录', () => {
  const legacy = makeHighlight({ note: '旧批注' });
  const { id, pdfUri } = legacy;
  const exact = makeHighlight({ pdfFingerprint: 'fp-a' });
  const moved = makeHighlight({ pdfUri: 'file:///other.pdf', pdfFingerprint: ' fp-a ' });
  const all = [legacy, exact, moved];
  const snapshot = all.map(item => ({ ...item }));

  assert.deepEqual(updateHighlightNote(all, id, '新批注', pdfUri, ' fp-a ').items, [
    legacy, { ...exact, note: '新批注' }, { ...moved, note: '新批注' },
  ]);
  assert.deepEqual(updateHighlightColor(all, id, 'blue', pdfUri, 'fp-a').items, [
    legacy, { ...exact, color: 'blue' }, { ...moved, color: 'blue' },
  ]);
  assert.deepEqual(deleteHighlight(all, id, pdfUri, 'fp-a').items, [legacy]);
  assert.deepEqual(all, snapshot);
});

test('同 ID 无精确指纹命中时仍可修改和删除同 URI 旧记录', () => {
  const legacy = makeHighlight({ pdfFingerprint: '  ' });
  const { id, pdfUri } = legacy;
  const other = makeHighlight({ id: 'other', pdfFingerprint: 'fp-a' });
  const conflict = makeHighlight({ pdfFingerprint: 'fp-b' });
  const all = [legacy, other, conflict];
  assert.deepEqual(updateHighlightNote(all, id, '新批注', pdfUri, 'fp-a').items, [
    { ...legacy, note: '新批注' }, other, conflict,
  ]);
  assert.deepEqual(updateHighlightColor(all, id, 'blue', pdfUri, 'fp-a').items, [
    { ...legacy, color: 'blue' }, other, conflict,
  ]);
  assert.deepEqual(deleteHighlight(all, id, pdfUri, 'fp-a').items, [other, conflict]);
});

test('当前指纹缺失时拒绝清空同 URI 的多指纹或指纹混合旧记录', () => {
  const first = makeHighlight({ pdfFingerprint: 'fp-a' });
  const other = makeHighlight({ pdfUri: 'file:///other.pdf' });
  for (const pdfFingerprint of ['fp-b', undefined, '  ']) {
    const all = [first, makeHighlight({ id: 'h2', pdfFingerprint }), other];
    const remaining = filterOutHighlightsForPdf(all, undefined, first.pdfUri);
    assert.notEqual(remaining, all);
    assert.deepEqual(remaining, all);
  }
});

test('当前指纹为空白时允许清空同 URI 的单一指纹或纯旧记录', () => {
  const other = makeHighlight({ pdfUri: 'file:///other.pdf', pdfFingerprint: 'fp-b' });
  for (const pdfFingerprint of ['fp-a', undefined]) {
    const first = makeHighlight({ pdfFingerprint });
    const second = makeHighlight({ id: 'h2', pdfFingerprint: pdfFingerprint ? ' fp-a ' : ' ' });
    assert.deepEqual(filterOutHighlightsForPdf([first, second, other], ' ', first.pdfUri), [other]);
  }
});

test('划线与想法解耦：color 支持 none 且取消划线保留想法、仅想法可独立删除', () => {
  const msgColor: AddHighlightMessage['color'] = 'none';
  const noteOnly = makeHighlight({
    id: 'note-only',
    color: msgColor,
    note: '只写想法不划线',
    pdfFingerprint: 'fp-a',
  });
  assert.equal(noteOnly.color, 'none');

  // 有想法时取消划线：color 变为 'none' 且 note 原样保留
  const coloredWithNote = makeHighlight({
    id: 'hl-note',
    color: 'green',
    note: '保留这条想法',
    pdfFingerprint: 'fp-a',
  });
  const { id, pdfUri } = coloredWithNote;
  const downgraded = updateHighlightColor([coloredWithNote], id, 'none', pdfUri, 'fp-a');
  assert.equal(downgraded.changed, true);
  assert.equal(downgraded.items[0].color, 'none');
  assert.equal(downgraded.items[0].note, '保留这条想法');

  // 仅想法记录升级回彩色划线时想法保留
  const upgraded = updateHighlightColor(downgraded.items, id, 'blue', pdfUri, 'fp-a');
  assert.equal(upgraded.items[0].color, 'blue');
  assert.equal(upgraded.items[0].note, '保留这条想法');

  // 有划线时取消想法：仅清空 note，保留原 color
  const clearedNote = updateHighlightNote(upgraded.items, id, '', pdfUri, 'fp-a');
  assert.equal(clearedNote.items[0].color, 'blue');
  assert.equal(clearedNote.items[0].note, '');

  // 仅想法时删除：整条记录被移除，不影响其他记录
  const mixed = [noteOnly, coloredWithNote];
  const afterDelete = deleteHighlight(mixed, noteOnly.id, noteOnly.pdfUri, noteOnly.pdfFingerprint);
  assert.equal(afterDelete.changed, true);
  assert.deepEqual(afterDelete.items, [coloredWithNote]);
});
