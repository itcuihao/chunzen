import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectLayoutProfile,
  getLayoutProfileParams,
  normalizeLayoutProfileId,
} from '../src/webviews/pdfViewer/layoutProfiles.ts';

test('normalizeLayoutProfileId: 仅接受合法枚举，其余回退 auto', () => {
  assert.equal(normalizeLayoutProfileId('auto'), 'auto');
  assert.equal(normalizeLayoutProfileId('biomed-2col'), 'biomed-2col');
  assert.equal(normalizeLayoutProfileId('cs-2col'), 'cs-2col');
  assert.equal(normalizeLayoutProfileId('preprint-1col'), 'preprint-1col');
  assert.equal(normalizeLayoutProfileId('dense-compact'), 'dense-compact');
  assert.equal(normalizeLayoutProfileId('unknown'), 'auto');
  assert.equal(normalizeLayoutProfileId(null), 'auto');
});

test('detectLayoutProfile: 优先按 DOI 前缀精确识别期刊类型', () => {
  assert.deepEqual(detectLayoutProfile({ doi: '10.1084/jem.20232123' }), {
    profile: 'biomed-2col',
    reason: 'doi',
  });
  assert.deepEqual(detectLayoutProfile({ doi: '10.1038/s41586-020-2649-2' }), {
    profile: 'biomed-2col',
    reason: 'doi',
  });
  assert.deepEqual(detectLayoutProfile({ doi: '10.1109/CVPR.2023.00012' }), {
    profile: 'cs-2col',
    reason: 'doi',
  });
  assert.deepEqual(detectLayoutProfile({ doi: '10.1145/3544548.3580900' }), {
    profile: 'cs-2col',
    reason: 'doi',
  });
  assert.deepEqual(detectLayoutProfile({ doi: '10.3390/ijerph19010001' }), {
    profile: 'dense-compact',
    reason: 'doi',
  });
});

test('detectLayoutProfile: 无 DOI 时按期刊名、中文占比与几何特征兜底', () => {
  assert.deepEqual(
    detectLayoutProfile({ firstPageText: 'Journal of Experimental Medicine https://rupress.org' }),
    { profile: 'biomed-2col', reason: 'journal' }
  );
  assert.deepEqual(
    detectLayoutProfile({ firstPageText: 'IEEE Transactions on Pattern Analysis and Machine Intelligence' }),
    { profile: 'cs-2col', reason: 'journal' }
  );
  assert.deepEqual(
    detectLayoutProfile({ firstPageText: 'ScienceDirect Current Opinion in Cell Biology' }),
    { profile: 'dense-compact', reason: 'journal' }
  );
  assert.deepEqual(
    detectLayoutProfile({ firstPageText: '本文提出了一种基于深度学习的学术论文版面分析方法与实验验证。' }),
    { profile: 'preprint-1col', reason: 'cjk' }
  );
  assert.deepEqual(
    detectLayoutProfile({ firstPageText: 'Some paper', doubleColumnSupport: 0.45 }),
    { profile: 'biomed-2col', reason: 'geometry' }
  );
  assert.deepEqual(
    detectLayoutProfile({ firstPageText: 'Plain preprint' }),
    { profile: 'preprint-1col', reason: 'default' }
  );
});

test('layout profile params: biomed-2col 与 preprint-1col 关键参数符合预期', () => {
  const biomed = getLayoutProfileParams('biomed-2col');
  assert.equal(biomed.firstLineIndentRequireSpacing, false);
  assert.equal(biomed.strictHeadingGuard, true);
  assert.equal(biomed.enableSidebarDetection, false);

  const single = getLayoutProfileParams('preprint-1col');
  assert.equal(single.columnMode, 'single');
  assert.equal(single.enableSidebarDetection, false);

  const dense = getLayoutProfileParams('dense-compact');
  assert.equal(dense.enableSidebarDetection, true);
});
