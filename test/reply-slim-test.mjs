import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/adapters/base.js', import.meta.url), 'utf8');
const start = src.indexOf('function replyRoot(node)');
const end = src.indexOf('// 轮询：最新回复', start);
if (start < 0 || end < 0) {
  console.error('missing reply slim helpers');
  process.exit(1);
}
const { isSvgDumpText, guestInvoke } = new Function(src.slice(start, end) + '\nreturn { isSvgDumpText, guestInvoke };')();

let n = 0;
function ok(cond, msg) {
  n++;
  if (!cond) { console.error('FAIL', msg); process.exit(1); }
}

const dump = ('#svg-mermaid-diagram-ahu8fuz{font-family:trebuchet ms}@keyframes edge-animation-frame{from{stroke-dashoffset:0}to{stroke-dashoffset:0}}.edge-animation-slow{stroke-dasharray:9.5}').repeat(2);
ok(isSvgDumpText(dump), 'compiled svg css is a dump');
ok(!isSvgDumpText('目标：预测下一个 Token。输出文字、代码、回答。'), 'short prose stays');
ok(!isSvgDumpText('流程图可以用 mermaid。' + '正文。'.repeat(80)), 'long prose without svg markers stays');

function guestPoll(cfg) { return cfg; }
const expr = guestInvoke(guestPoll, { response: ['.md'] });
ok(expr.includes('function slimReplyClone') && expr.includes('function replyRoot') && expr.includes('return guestPoll('), 'guest call carries the shared slim');
ok(expr.includes('".md"'), 'config is passed into the guest call');
ok(src.includes('guestInvoke, isSvgDumpText'), 'guestInvoke is exported out of the guest IIFE');
ok(readFileSync(new URL('../src/core/core.js', import.meta.url), 'utf8').includes('guestInvoke } = window.PolyAdapters'), 'renderer destructures guestInvoke');

const files = ['chat/lifecycle.js', 'chat/cards.js', 'harness/harness.js', 'harness/agent.js', 'core/shell.js', 'services/mcp-bridge.js'];
for (const f of files) {
  const body = readFileSync(new URL('../src/' + f, import.meta.url), 'utf8');
  ok(!body.includes('guestPoll.toString') && !body.includes('guestInlineImages.toString'), f + ' uses guestInvoke');
}

console.log('reply-slim ' + n + ' ok');
