// SSE 旁路解析器回归：豆包/DeepSeek 事件流 → 完整正文 + 思考 + 完成标记；含 CDP CP1252 乱码还原。
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { fixBodyText, parseDoubaoSSE, parseDeepSeekSSE, parseCapturedSSE } = require('../net-capture.js');

let n = 0;
function ok(cond, msg) {
  n++;
  if (!cond) { console.error('FAIL', msg); process.exit(1); }
}
const CP1252 = {
  0x20AC: 0x80, 0x201A: 0x82, 0x0192: 0x83, 0x201E: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87,
  0x02C6: 0x88, 0x2030: 0x89, 0x0160: 0x8A, 0x2039: 0x8B, 0x0152: 0x8C, 0x017D: 0x8E, 0x2018: 0x91,
  0x2019: 0x92, 0x201C: 0x93, 0x201D: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02DC: 0x98,
  0x2122: 0x99, 0x0161: 0x9A, 0x203A: 0x9B, 0x0153: 0x9C, 0x017E: 0x9E, 0x0178: 0x9F
};
function mojibake(s) {
  let out = '';
  for (const b of Buffer.from(String(s), 'utf8')) out += (b >= 0x80 && b <= 0x9F && CP1252[b] !== undefined) ? String.fromCodePoint(CP1252[b]) : String.fromCharCode(b);
  return out;
}

const dbBody = [
  'event: STREAM_MSG_NOTIFY',
  'data: {"content":{"content_block":[{"block_type":10000,"content":{"text_block":{"text":"# 标题"}}}]}}',
  '',
  'event: STREAM_CHUNK',
  'data: {"patch_op":[{"patch_value":{"content_block":[{"block_type":10000,"content":{"text_block":{"text":"\\n"}}}]}}]}',
  '',
  'event: CHUNK_DELTA',
  'data: {"text":"正文第一段"}',
  '',
  'event: STREAM_CHUNK',
  'data: {"patch_op":[{"patch_value":{"content_block":[{"block_type":10000,"content":{"text_block":{"text":" "}}}]}}]}',
  '',
  'event: SSE_REPLY_END',
  'data: {"end_type":3}',
  ''
].join('\n');
const dbFixed = fixBodyText(mojibake(dbBody));
ok(dbFixed.includes('正文第一段'), 'CP1252 mojibake body is restored to UTF-8');
const db = parseDoubaoSSE(dbFixed);
ok(db.text === '# 标题\n正文第一段 ', 'Doubao text blocks + CHUNK_DELTA join in order');
ok(db.finished === true, 'Doubao end_type=3 marks finished');
ok(parseCapturedSSE('doubao', dbFixed).text.includes('正文第一段'), 'parseCapturedSSE routes doubao');
ok(fixBodyText('正常中文正文。') === '正常中文正文。', 'real UTF-8 Chinese is untouched');

const dsBody = [
  'event: message',
  'data: {"v":{"response":{"fragments":[{"type":"THINK","content":"想"}]}}}',
  '',
  'event: message',
  'data: {"p":"response/fragments/-1/content","o":"APPEND","v":"法"}',
  '',
  'event: message',
  'data: {"p":"response/fragments","v":[{"type":"THINK","content":"想法"},{"type":"RESPONSE","content":"## 答"}]}',
  '',
  'event: message',
  'data: {"p":"response/fragments/-1/content","o":"APPEND","v":"案"}',
  '',
  'event: message',
  'data: {"v":"。\\n完成"}',
  '',
  'event: message',
  'data: {"p":"response/status","o":"SET","v":"FINISHED"}',
  ''
].join('\n');
const ds = parseDeepSeekSSE(dsBody);
ok(ds.text === '## 答案。\n完成', 'DeepSeek RESPONSE fragment text is reconstructed');
ok(ds.think === '想法', 'DeepSeek THINK fragment is kept separately');
ok(ds.finished === true, 'DeepSeek FINISHED status marks finished');
ok(parseDeepSeekSSE(dsBody.replace('FINISHED', 'IN_PROGRESS')).finished === false, 'DeepSeek non-FINISHED is incomplete');

// DeepSeek 搜索模式：response 级 BATCH 更新 fragments、fragment 级 BATCH 追加引用、content 补丁省略 o 仍为追加
const dsSearch = [
  'event: message',
  'data: {"v":{"response":{"fragments":[{"id":2,"type":"THINK","content":"想"}]}}}',
  '',
  'event: message',
  'data: {"p":"response","o":"BATCH","v":[{"p":"fragments","v":[{"id":2,"type":"THINK","content":"想搜"},{"id":3,"type":"TOOL_SEARCH","content":"搜索到 27 个网页"}]},{"p":"has_pending_fragment","v":false}]}',
  '',
  'event: message',
  'data: {"p":"response/fragments","v":[{"id":2,"type":"THINK","content":"想搜"},{"id":3,"type":"TOOL_SEARCH","content":"搜索到 27 个网页"},{"id":11,"type":"RESPONSE","content":"[["}]}',
  '',
  'event: message',
  'data: {"p":"response/fragments/-1/content","o":"APPEND","v":"F"}',
  '',
  'event: message',
  'data: {"v":"INAL]]\\n先给结论"}',
  '',
  'event: message',
  'data: {"p":"response/fragments/-1/content","v":"。"}',
  '',
  'event: message',
  'data: {"v":"补充正文"}',
  '',
  'event: message',
  'data: {"p":"response/fragments/-1","o":"BATCH","v":[{"p":"content","o":"APPEND","v":"[reference:0]"},{"p":"status","v":"FINISHED"}]}',
  '',
  'event: message',
  'data: {"p":"response/status","o":"SET","v":"FINISHED"}',
  ''
].join('\n');
const dss = parseDeepSeekSSE(dsSearch);
ok(dss.text === '[[FINAL]]\n先给结论。补充正文[reference:0]', 'DeepSeek search BATCH patches + omitted-o append keep full text: ' + JSON.stringify(dss.text));
ok(dss.think === '想搜', 'DeepSeek search THINK is kept separately');
ok(dss.finished === true, 'DeepSeek search FINISHED');

console.log('net-capture ' + n + ' ok');
