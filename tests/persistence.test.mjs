import test from 'node:test';
import assert from 'node:assert/strict';
import { StatePersister } from '../plugin/src/persistence.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('StatePersister debounces rapid schedules into a single write of the latest snapshot', async () => {
  const writes = [];
  const p = new StatePersister(async (data) => { writes.push(data); }, { debounceMs: 20 });
  for (let i = 0; i < 10; i++) {
    const obj = { v: i };
    p.schedule(() => obj);
  }
  assert.equal(writes.length, 0, 'nothing written synchronously on schedule');
  await sleep(60);
  assert.equal(writes.length, 1, 'debounced to 1 write');
  assert.equal(writes[0].v, 9);
  await p.close();
});

test('StatePersister serializes writes under slow storage (no overlap, no out-of-order)', async () => {
  let active = 0, maxActive = 0;
  const savedOrder = [];
  const p = new StatePersister(async (data) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await sleep(data.delay);
    savedOrder.push(data.v);
    active -= 1;
  }, { debounceMs: 5 });

  p.schedule(() => ({ v: 1, delay: 40 }));
  await sleep(10); // 第一笔已开始慢写
  for (let i = 2; i <= 6; i++) p.schedule(() => ({ v: i, delay: 1 }));
  await p.close();

  assert.equal(maxActive, 1, 'writes never overlap');
  assert.equal(savedOrder[savedOrder.length - 1], 6, 'final persisted snapshot is the latest state');
  assert.deepEqual(savedOrder, [...savedOrder].sort((a, b) => a - b), 'write completion order never regresses');
});

test('schedule after close is ignored', async () => {
  let count = 0;
  const p = new StatePersister(async () => { count += 1; }, { debounceMs: 5 });
  await p.close();
  p.schedule(() => ({ v: 1 }));
  await sleep(20);
  assert.equal(count, 0);
});
