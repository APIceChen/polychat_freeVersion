import { readFileSync } from 'node:fs';

const hsrc = readFileSync(new URL('../src/harness/harness.js', import.meta.url), 'utf8');
const asrc = readFileSync(new URL('../src/harness/agent.js', import.meta.url), 'utf8');
const hStart = hsrc.indexOf('function hxToolAttempt(text)');
const hEnd = hsrc.indexOf('function hxRepairMsg(', hStart);
const aStart = asrc.indexOf('function sanitizeJsonEscapes(');
const aEnd = asrc.indexOf('async function agentAsk(', aStart);
if (hStart < 0 || hEnd < 0 || aStart < 0 || aEnd < 0) { console.error('missing classify sources'); process.exit(1); }
const { hxClassifyReply } = new Function(
  asrc.slice(aStart, aEnd) + '\n' + hsrc.slice(hStart, hEnd) +
  '\nreturn { hxClassifyReply };'
)();

let n = 0;
function ok(cond, msg) { n++; if (!cond) { console.error('FAIL', msg); process.exit(1); } }
const eq = (r, kind, via, extra) => {
  ok(r && r.kind === kind && r.via === via && (!extra || extra(r)), 'expected ' + kind + '/' + via + ': ' + JSON.stringify(r));
};

eq(hxClassifyReply('[[FINAL]]\n# 标题\n\n正文。'), 'final', 'marker', (r) => r.final === '# 标题\n\n正文。');
eq(hxClassifyReply('```markdown\n[[FINAL]]\n正文\n```'), 'final', 'marker', (r) => r.final === '正文');
eq(hxClassifyReply('{"thought":"核对","final":"| A | B |\\n| --- | --- |\\n| 1 | 2 |"}'), 'final', 'json', (r) => r.final.includes('| --- |') && r.thought === '核对');
eq(hxClassifyReply('{"thought":"一句话","tool":"final","args":{}}'), 'final', 'json', (r) => r.final === '一句话');
eq(hxClassifyReply('{"thought":"写到一半","final":"# 同期头部模型对比\\n\\n| 模型 | 厂商 |\\n| --- | --- |\\n| Grok 4.7 | xAI |'), 'final', 'salvage', (r) => r.final.includes('# 同期头部模型对比') && r.salvageCut === 'json');
eq(hxClassifyReply('不需要工具：直接 Markdown 回答即可。'), 'final', 'plain', (r) => r.final.includes('直接 Markdown'));
eq(hxClassifyReply('搜索 4 个关键词，参考 21 篇资料\n## 标题\n正文'), 'final', 'plain', (r) => !r.final.includes('搜索 4') && r.final.includes('标题'));
eq(hxClassifyReply('```json\n{"thought":"列目录","tool":"fs.list","args":{"path":"."}}\n```'), 'tool', 'json', (r) => r.tool === 'fs.list' && r.args.path === '.');
eq(hxClassifyReply('{"thought":"x","tool":"shell.exec","args":{"cmd":"node --version"}}'), 'tool', 'json', (r) => r.tool === 'shell.exec');
eq(hxClassifyReply('{"thought":"先看","tool":"fs.list","args":{"path":"."'), 'invalid', undefined, (r) => r.reason === 'tool-json');
eq(hxClassifyReply('{"thought":"只有思考"}'), 'invalid', undefined, (r) => r.reason === 'tool-json');
eq(hxClassifyReply('   \n  '), 'invalid', undefined, (r) => r.reason === 'empty');
eq(hxClassifyReply('示例片段：{"tool":"fs.list"} 只是正文里的说明。'), 'tool', 'json');
eq(hxClassifyReply('说明：JSON 只是正文里的记号，这里没有完整对象。'), 'final', 'plain');
console.log('hx-classify ' + n + ' ok');
