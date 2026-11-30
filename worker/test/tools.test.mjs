// AI のツール定義が API の上限に収まっているか（strict は20個まで、strict 全体で union の引数は16個まで）
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { __toolDefs } from '../src/agent.js';

const plan = JSON.parse(readFileSync(new URL('../../web/data/plan.json', import.meta.url)));

test('ツール定義が API の上限に収まる', () => {
  const strict = __toolDefs(plan).filter((d) => d.strict);
  const unions = strict.reduce((n, d) => n + Object.values(d.input_schema.properties).filter((p) => p.anyOf || Array.isArray(p.type)).length, 0);
  assert.ok(strict.length <= 20, `strict ${strict.length}`);
  assert.ok(unions <= 16, `union ${unions}`);
});
