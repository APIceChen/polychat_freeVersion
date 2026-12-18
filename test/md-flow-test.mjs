import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/chat/rich.js', import.meta.url), 'utf8');
const start = src.indexOf('function mermaidFenceHtml(src)');
const end = src.indexOf('function renderReplyBody(', start);
if (start < 0 || end < 0) {
  console.error('missing mermaidFenceHtml');
  process.exit(1);
}
const { mermaidFenceHtml, mdToHtml } = new Function(
  'const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", \'"\': "&quot;" }[c]));\n' +
  src.slice(start, end) + '\nreturn { mermaidFenceHtml, mdToHtml };'
)();

let n = 0;
function ok(cond, msg) {
  n++;
  if (!cond) { console.error('FAIL', msg); process.exit(1); }
}

const chain = mermaidFenceHtml('flowchart TD\nA[图像/视频] --> B[Encoder]\nB --> C[下一帧表征]');
ok(chain.includes('md-flow-node') && chain.split('md-flow-node').length === 4, 'linear chain has three nodes');
ok(chain.includes('图像/视频') && chain.includes('md-flow-arrow'), 'labels and arrows survive');

const two = mermaidFenceHtml('flowchart TD\nsubgraph jepa [JEPA 路线]\nA[观测] --> B[编码器]\nend\nsubgraph llm [LLM 路线]\nC[文本] --> D[Tokenizer]\nend');
ok(two.split('md-flow"').length === 3 && two.includes('JEPA 路线') && two.includes('LLM 路线'), 'two subgraphs stay two flows');

ok(mermaidFenceHtml('flowchart TD\nA[根] --> B[左]\nA --> C[右]') === '', 'a branch falls back');
ok(mermaidFenceHtml('') === '', 'empty source falls back');
ok(mermaidFenceHtml('flowchart TD\nA[注入<script>] --> B[下]') .includes('&lt;script&gt;'), 'node labels are escaped');

const html = mdToHtml('对比\n\n| 维度 | LLM |\n| --- | --- |\n| 目标 | token |\n\n```mermaid\nflowchart TD\nA[观测] --> B[编码器]\n```\n');
ok(html.includes('<table>') && html.includes('<th>维度</th>') && html.includes('md-flow-node'), 'markdown table and mermaid render together');
ok(!html.includes('```'), 'fences are not left as text');

console.log('md-flow ' + n + ' ok');
