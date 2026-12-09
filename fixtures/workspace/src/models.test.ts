import { describe, it } from 'node:test';
import assert from 'node:assert';
import { greet } from './models';

describe('models', () => {
  it('greets calmly', () => {
    assert.strictEqual(greet({ id: '1', name: 'Ada' }), 'Hello, Ada.');
  });

  it('greets excitedly', () => {
    assert.strictEqual(greet({ id: '1', name: 'Ada' }, true), 'Hello, Ada!');
  });
});
