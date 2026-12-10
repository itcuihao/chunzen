import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  startProgress,
  advanceProgress,
  shouldAbort,
  summarizeFailure
} from '../src/services/pageTranslateProgress.ts';

test('startProgress 初始为零计数', () => {
  const p = startProgress(3, 10);
  assert.deepEqual(p, { pageNumber: 3, current: 0, total: 10, failed: 0, consecutiveFailures: 0 });
});

test('advanceProgress 成功推进并清零连续失败', () => {
  let p = startProgress(1, 3);
  p = advanceProgress(p, { ok: false, error: 'boom' });
  p = advanceProgress(p, { ok: true });
  assert.equal(p.current, 2);
  assert.equal(p.failed, 1);
  assert.equal(p.consecutiveFailures, 0);
  assert.equal(p.firstError, 'boom');
});

test('advanceProgress 不修改入参且只保留首个错误', () => {
  const p0 = startProgress(1, 3);
  const p1 = advanceProgress(p0, { ok: false, error: 'first' });
  const p2 = advanceProgress(p1, { ok: false, error: 'second' });
  assert.equal(p0.current, 0);
  assert.equal(p0.failed, 0);
  assert.equal(p2.firstError, 'first');
  assert.equal(p2.failed, 2);
  assert.equal(p2.consecutiveFailures, 2);
});

test('shouldAbort 连续失败达阈值即熔断', () => {
  let p = startProgress(1, 10);
  assert.equal(shouldAbort(p, 3), false);
  p = advanceProgress(p, { ok: false, error: 'e' });
  p = advanceProgress(p, { ok: false, error: 'e' });
  assert.equal(shouldAbort(p, 3), false);
  p = advanceProgress(p, { ok: false, error: 'e' });
  assert.equal(shouldAbort(p, 3), true);
  // 一次成功后重新计数
  p = advanceProgress(p, { ok: true });
  assert.equal(shouldAbort(p, 3), false);
});

test('summarizeFailure 无失败返回 undefined，有失败给出计数与首因', () => {
  let p = startProgress(2, 5);
  assert.equal(summarizeFailure(p), undefined);
  p = advanceProgress(p, { ok: true });
  assert.equal(summarizeFailure(p), undefined);
  p = advanceProgress(p, { ok: false, error: '百度翻译错误 54003: Invalid Access Limit' });
  const msg = summarizeFailure(p);
  assert.ok(msg);
  assert.match(msg, /1\/5/);
  assert.match(msg, /54003/);
});