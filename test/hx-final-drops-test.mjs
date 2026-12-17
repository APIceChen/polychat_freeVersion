import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/harness/harness.js', import.meta.url), 'utf8');
const start = src.indexOf('function hxRepairPrior(steps)');
const end = src.indexOf('function hxRepairMsg(', start);
if (start < 0 || end < 0) {
  console.error('missing hxFinalDropsAnswer');
  process.exit(1);
}
const { hxRepairPrior, hxFinalDropsAnswer } = new Function(src.slice(start, end) + '\nreturn { hxRepairPrior, hxFinalDropsAnswer };')();

const long = '发布仓库只放安装包。源码在另一个仓库。'.repeat(8);
let n = 0;
function ok(cond, msg) {
  n++;
  if (!cond) { console.error('FAIL', msg); process.exit(1); }
}

ok(hxFinalDropsAnswer('协议修复完成', long), 'status line drops the answer');
ok(!hxFinalDropsAnswer('协议修复演练完成：首次回复未遵循协议，聚合台发提醒后改为合法 JSON。', '好的，我先看看工作区。'), 'short demo prose stays');
ok(!hxFinalDropsAnswer(long.slice(0, 100), long), 'final that restates the answer stays');
const steps = [{ k: 'repair', prior: long }, { tool: 'fs.list' }];
ok(hxRepairPrior(steps) === '', 'tool after repair keeps the new final');
ok(hxRepairPrior([{ k: 'repair', prior: long }]) === long, 'repair with no tool keeps the prior');

console.log('hx-final-drops ' + n + ' ok');
