import { test } from 'node:test';
import assert from 'node:assert/strict';
import { announceListening } from '../src/startup-output.js';

test('startup pairing opens only after the listening line is fully written', async () => {
  const order: string[] = [];
  let complete!: () => void;
  const pending = announceListening(done => { order.push('write started'); complete = () => { order.push('write finished'); done(); }; }, () => { order.push('pair opened'); });
  await Promise.resolve();
  assert.deepEqual(order, ['write started']);
  complete();
  await pending;
  assert.deepEqual(order, ['write started', 'write finished', 'pair opened']);
});
