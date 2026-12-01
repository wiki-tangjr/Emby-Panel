import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROUTES = [
  'app/api/shop/orders/route.ts',
  'app/api/shop/all-orders/route.ts',
];

const ALLOWED_TASK_FIELDS = new Set([
  'id',
  'kind',
  'status',
  'compensationStatus',
  'completedAt',
]);

const FORBIDDEN_TASK_FIELDS = [
  'attempts',
  'lastError',
  'upstreamMemberId',
  'lastAttemptAt',
];

function selectedTaskFields(source, file) {
  const match = source.match(
    /upstreamDeliveryTasks:\s*\{\s*select:\s*\{([\s\S]*?)\},\s*orderBy:/,
  );
  assert.ok(match, `${file} must explicitly select customer delivery-task fields`);
  return [...match[1].matchAll(/^\s*(\w+):\s*true,?\s*$/gm)].map((item) => item[1]);
}

test('customer delivery APIs expose only safe task fields', () => {
  for (const relative of ROUTES) {
    const source = fs.readFileSync(path.join(ROOT, relative), 'utf8');
    const fields = selectedTaskFields(source, relative);
    assert.deepEqual(new Set(fields), ALLOWED_TASK_FIELDS, relative);
    assert.equal(fields.length, ALLOWED_TASK_FIELDS.size, `${relative} must not duplicate task fields`);
    for (const field of FORBIDDEN_TASK_FIELDS) {
      assert.equal(fields.includes(field), false, `${relative} leaked ${field}`);
    }
  }
});
