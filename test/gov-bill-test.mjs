// 治理计费：Web LLM 计入节省，本地大脑只计数不计入
import fs from 'node:fs';
import vm from 'node:vm';
const ctx = {};
vm.runInNewContext(fs.readFileSync(new URL('../src/services/gov-bill.js', import.meta.url), 'utf8'), ctx);
const { govEstTokens, govIsLocalCall, govCallFee, govYuan, govBillOf, govChart } = ctx;
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };

check('中文一字一 token，ASCII 四字一 token', govEstTokens('你好') === 2 && govEstTokens('abcd') === 1 && govEstTokens('a') === 1 && govEstTokens('') === 0);
check('本地大脑是 local', govIsLocalCall('brain') && !govIsLocalCall('doubao') && !govIsLocalCall('demo'));
const bill = govBillOf([
  { prompt: '问', memLine: '记', replies: { doubao: { status: 'done', text: '网页答' }, brain: { status: 'done', text: '本地答' }, demo: { status: 'queued', text: '' } } },
  { prompt: '(仅附件)', replies: { brain: { status: 'failed', text: '' } } }
]);
check('网页完成计一次并累计节省', bill.web === 1 && bill.saved === govEstTokens('问\n记') + govEstTokens('网页答'), JSON.stringify(bill));
check('本地完成与失败都计数，且不进入节省', bill.local === 2 && bill.localTokens === govEstTokens('问\n记') + govEstTokens('本地答') && bill.saved !== bill.saved + bill.localTokens);
check('进行中的网页回复不计数', bill.web === 1);
const html = fs.readFileSync(new URL('../src/index.html', import.meta.url), 'utf8');
const billAt = html.indexOf('services/gov-bill.js');
check('看板有计费区、时段开关，且计费脚本先于看板脚本', html.includes('id="govBill"') && html.includes('data-govrange="all"') && billAt > 0 && billAt < html.indexOf('services/gov.js'));
const now = new Date(2026, 11, 17, 15, 0, 0).getTime();
const rounds = [
  { at: now, prompt: '今', replies: { doubao: { status: 'done', text: '答' } } },
  { at: now - 8 * 86400000, prompt: '旧', replies: { doubao: { status: 'done', text: '答' } } },
  { prompt: '无', replies: { brain: { status: 'done', text: '地' } } }
];
const day = govBillOf(rounds, 'day', now);
const week = govBillOf(rounds, '7d', now);
const all = govBillOf(rounds, 'all', now);
check('今日与7天只统计带时间的网页调用', day.web === 1 && day.local === 0 && week.web === 1 && week.local === 0, JSON.stringify({ day, week }));
check('全部包含未标时间的历史，本地仍不计入节省', all.web === 2 && all.local === 1 && all.saved === all.bySite.filter((s) => s.pid !== 'brain').reduce((n, s) => n + s.saved, 0));
const peak = new Date(2026, 11, 16, 10, 0, 0).getTime();
const off = new Date(2026, 11, 16, 20, 0, 0).getTime();
const weekend = new Date(2026, 11, 13, 10, 0, 0).getTime();
check('平峰未缓存输入每百万 1 元、输出 4 元，高峰加倍', govCallFee(1000000, 0, off) === 1 && govCallFee(0, 1000000, off) === 4 && govCallFee(1000000, 1000000, peak) === 10);
check('周末与无时间按平峰，不按高峰', govCallFee(1000000, 0, weekend) === 1 && govCallFee(1000000, 0, 0) === 1);
const priced = govBillOf([{ at: off, prompt: '问', replies: { doubao: { status: 'done', text: '答' }, brain: { status: 'done', text: '地' } } }]);
check('费用只含网页调用', priced.fee === govCallFee(govEstTokens('问'), govEstTokens('答'), off) && priced.bySite.find((s) => s.pid === 'brain').fee === 0);
const bars = govChart([{ name: '豆包', pid: 'doubao', web: 1, fee: 0.02, mark: '<span class="pavatar pavatar-logo">标</span>' }, { name: '<本地>', pid: 'brain', web: 0, local: 1, fee: 0 }]);
check('费用条只画网页站点并显示金额和品牌标', bars.includes('gov-brand') && bars.includes('pavatar-logo') && bars.includes('¥0.02') && bars.includes('&lt;本地&gt;') === false && bars.includes('豆包'));
check('金额保留小额', govYuan(0) === '¥0.0000' && govYuan(0.0038) === '¥0.0038' && govYuan(1.2) === '¥1.20');
console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
