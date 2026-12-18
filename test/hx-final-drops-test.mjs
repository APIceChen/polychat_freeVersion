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
const { hxToolAttempt, hxFormatMiss, hxReaskMsg, hxOnQuestion, hxStripWidget, hxSalvageFinal, hxDropPromptEcho, hxCite, hxStillWorking } = new Function(src.slice(toolAt, toolEnd) + '\nreturn { hxToolAttempt, hxFormatMiss, hxReaskMsg, hxOnQuestion, hxStripWidget, hxSalvageFinal, hxDropPromptEcho, hxCite, hxStillWorking };')();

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
const goal = '请对比 JEPA 和 LLM，并给一张流程图';
ok(hxFormatMiss('JEPA 预测表征。LLM 预测 token。', goal) === 'table', 'comparison without a pipe table is a format miss');
ok(hxFormatMiss('| 路线 | 目标 |\n| --- | --- |\n| JEPA | 表征 |', '请做对比表') === '', 'a pipe table satisfies the table rule');
ok(hxFormatMiss('Mermaid 对比图代码\n预览\n查看代码', goal) === 'widget', 'site preview chrome is a format miss');
ok(hxReaskMsg(goal).includes(goal) && hxReaskMsg(goal).includes('请继续回答'), 'reask keeps the original question');
ok(hxReaskMsg(goal, 'JEPA 不预测 token').includes('已有内容：JEPA 不预测 token'), 'reask carries what was already said');
ok(hxStillWorking('已思考（用时 6 秒）搜索到 43 个网页'), 'searching text is not a finished answer');
ok(!hxStillWorking('{"final":"# 标题\\n正文"}'), 'a final JSON is finished');
ok(!hxOnQuestion('好的，我按标准 Markdown 重新生成。', goal), 'a reply about the retry is not the answer');
ok(hxOnQuestion('JEPA 不预测 token，LLM 逐 token 生成。', goal), 'a reply that still discusses the question stays');
ok(hxFormatMiss('对比一下：普通调用和 Agent。', '常规流程是什么') === '', '对比 in passing prose is not a missing table');
const dirty = '常规流程：预览查看代码生成失败，请重试豆包你的 AI 助手，助力每日工作学习\n\n单次请求、单次应答。';
const cleaned = hxStripWidget(dirty);
ok(!cleaned.includes('查看代码') && !cleaned.includes('请重试') && cleaned.includes('单次请求'), 'widget residue is stripped before the release check');
ok(hxFormatMiss(cleaned, '常规流程是什么') === '', 'cleaned prose with no comparison can pass');
const banner = '搜索 3 个关键词，参考 11 篇资料 免费今天 10:09\n\n## 标题\n正文';
const noBanner = hxStripWidget(banner);
ok(!noBanner.includes('搜索 3') && !noBanner.includes('免费今天') && noBanner.includes('标题'), 'site hint bar is dropped');

const agentSrc = readFileSync(new URL('../src/harness/agent.js', import.meta.url), 'utf8');
const nAt = agentSrc.indexOf('function normalizeDecision(o)');
const nEnd = agentSrc.indexOf('function parseDecision(', nAt);
const normalizeDecision = new Function(agentSrc.slice(nAt, nEnd) + '\nreturn normalizeDecision;')();
const wrapped = normalizeDecision({ thought: 'Grok 不在单一天梯。', tool: 'final', args: {} });
ok(wrapped.final === 'Grok 不在单一天梯。' && wrapped.tool === undefined, 'tool final becomes a markdown final');
const kept = normalizeDecision({ thought: '一句话', tool: 'final', args: { markdown: '| A | B |\n| --- | --- |\n| 1 | 2 |' } });
ok(kept.thought === '一句话' && kept.final.includes('| --- |'), 'markdown in args stays in final');
const broken = '{"thought":"核对完了","final":"# 同期头部模型对比\\n\\n| 模型 | 厂商 |\\n| --- | --- |\\n| Grok 4.7 | xAI |';
ok(hxSalvageFinal(broken).includes('同期头部模型对比') && hxSalvageFinal(broken).includes('| --- |'), 'a truncated final JSON still yields the markdown');
ok(hxSalvageFinal('{"thought":"上一条是完整答复","final":""}') === '', 'an empty final is not salvaged');
ok(!src.includes('final 留空'), 'repair no longer tells the model to blank a finished answer');
const ds = '搜索 2 个关键词，参考 12 篇资料\njson复制下载\n{"thought":"ok","final":"# 同期头部模型对比\\n\\n| 模型 | 厂商 |\\n| --- | --- |"}';
const dsClean = hxStripWidget(ds);
ok(!dsClean.includes('json复制下载') && !dsClean.includes('搜索 2'), 'DeepSeek code-bar and search hint are stripped');
const got = hxSalvageFinal(dsClean);
ok(got.startsWith('# 同期头部模型对比') && got.indexOf('| --- |') > 0, 'DeepSeek final markdown is unescaped');
const echoed = '[[POLYCHAT-AGENT]] v1\n【第一步】只输出一个 JSON\n问题：\n性价比而言如何选择\n已思考（用时 6 秒）用户想了解如何选择。\n\n## 选型\n按场景选。';
const cut = hxDropPromptEcho(echoed, '性价比而言如何选择');
ok(!cut.includes('POLYCHAT-AGENT') && !cut.includes('【第一步】') && cut.includes('## 选型'), 'prompt echo is cut out of the answer');
ok(hxStripWidget('免费今天 10:35\n## 标题').includes('标题') && !hxStripWidget('免费·今天 10:35').includes('免费'), 'doubao free-tier stamp is dropped');
const cited = hxCite('局限于单一任务[reference:0]。', [{ t: 'Contents - ANI', href: 'https://ar5iv.labs.arxiv.org/html/2605.16844' }]);
ok(cited === '局限于单一任务[Contents - ANI](https://ar5iv.labs.arxiv.org/html/2605.16844)。', 'DeepSeek reference index becomes a markdown link');
ok(hxCite('没有编号。', []) === '没有编号。', 'text without a reference index stays');

console.log('hx-final-drops ' + n + ' ok');
