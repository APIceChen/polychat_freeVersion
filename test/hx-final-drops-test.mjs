import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/harness/harness.js', import.meta.url), 'utf8');
const start = src.indexOf('function hxRepairPrior(steps)');
const end = src.indexOf('function hxRepairMsg(', start);
const toolAt = src.indexOf('function hxToolAttempt(text)');
const toolEnd = src.indexOf('function hxRepairMsg(', toolAt);
if (start < 0 || end < 0) {
  console.error('missing hxFinalDropsAnswer');
  process.exit(1);
}
const { hxRepairPrior, hxFinalDropsAnswer } = new Function(src.slice(start, end) + '\nreturn { hxRepairPrior, hxFinalDropsAnswer };')();
const hxToolAttempt = new Function(src.slice(toolAt, toolEnd) + '\nreturn hxToolAttempt;')();

const long = '发布仓库只放安装包。源码在另一个仓库。'.repeat(8);
let n = 0;
function ok(cond, msg) {
  n++;
  if (!cond) { console.error('FAIL', msg); process.exit(1); }
}

ok(hxFinalDropsAnswer('协议修复完成', long), 'status line drops the answer');
ok(hxFinalDropsAnswer('', long), 'empty final keeps the original');
ok(!hxFinalDropsAnswer('协议修复演练完成：首次回复未遵循协议，聚合台发提醒后改为合法 JSON。', '好的，我先看看工作区。'), 'short demo prose stays');
const full = '给你几种不同风格，直接复制发群里：\n\n简短平和版（推荐）\nrelease 仓库放打包成品，源码在 freeVersion 仓库，开源许可证也在里面。区分发布包和源码仓库，不是伪开源。\n\n玩梗轻松版\n已指路源码仓！release 只是打包好给人直接下载用的，源码单独放，开源精神在线。\n\n想要更俏皮一点的版本吗？';
const rewrite = 'release 仓库放打包成品，源码在 freeVersion 仓库，开源许可证也在里面。区分发布包和源码仓库，不是伪开源。\n\n已指路源码仓！release 只是打包好给人直接下载用的，源码单独放，开源精神在线。';
ok(hxFinalDropsAnswer(rewrite, full), 'shorter rewrite drops headings');
ok(!hxFinalDropsAnswer(full + '\n补充：许可证在源码仓。', full), 'longer new final stays');
const steps = [{ k: 'repair', prior: long }, { tool: 'fs.list' }];
ok(hxRepairPrior(steps) === '', 'tool after repair keeps the new final');
ok(hxRepairPrior([{ k: 'repair', prior: long }]) === long, 'repair with no tool keeps the prior');
ok(!hxToolAttempt('给你几种不同风格，直接复制发群里：\n\n简短平和版'), 'prose is the answer');
ok(hxToolAttempt('{"thought":"先看","tool":"fs.list","args":{"path":"."'), 'broken tool JSON is a repair');
ok(!hxToolAttempt('```mermaid\nflowchart TD\nA[图像] --> B[编码器]\n```'), 'mermaid fence is the answer');
ok(!hxToolAttempt('| 维度 | LLM |\n| --- | --- |\n| 目标 | token |'), 'pipe table is the answer');
ok(hxToolAttempt('```json\n{"thought":"先看","tool":"fs.list","args":{"path":"."}}\n```'), 'json fence is a tool attempt');
ok(src.includes('管道表') && src.includes('```mermaid') && src.includes('"final":"给用户的终答纯文本"'), 'protocol asks for markdown and still documents JSON final');

console.log('hx-final-drops ' + n + ' ok');
