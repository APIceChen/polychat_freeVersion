// 套件 52（记忆生命周期）：导入去重、JSON/Markdown 导出、重复合并、孤儿关联提示与修复
// 安全约束：不发送站点消息；独立 profile；pc.* 快照/回写。
import fs from 'node:fs';
import path from 'node:path';

const CDP_PORT = Number(process.env.CDP_PORT || 9222);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws = null, mid = 0; const pending = new Map(); const errs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++mid; pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr, tries = 3) => { for (let i = 0; ; i++) { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (!r.exceptionDetails) return r.result.value; if (i >= tries - 1) throw new Error(expr.slice(0, 70) + ' => ' + JSON.stringify(r.exceptionDetails).slice(0, 300)); await sleep(600); } };
async function connectCDP() {
  let page = null;
  for (let i = 0; i < 30 && !page; i++) {
    try { const t = await (await fetch('http://127.0.0.1:' + CDP_PORT + '/json')).json(); page = t.find((x) => x.type === 'page' && x.url.includes('index.html')); } catch (_) {}
    if (!page) await sleep(700);
  }
  if (!page) throw new Error('找不到 PolyChat 页面 target');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onclose = () => { const ps = [...pending.values()]; pending.clear(); ps.forEach((fn) => fn({ error: { message: 'WS_CLOSED' } })); };
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(JSON.stringify(m.params.exceptionDetails).slice(0, 300)); };
  await send('Runtime.enable'); await send('Page.enable');
}
const waitFor = async (expr, ms = 25000, step = 300) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { let v = false; try { v = await ev(expr); } catch (_) {} if (v) return true; await sleep(step); } return false; };
const reload = async () => { await Promise.race([ev(`location.reload();true`).catch(() => {}), sleep(4000)]); await sleep(4500); try { ws.close(); } catch (_) {} await connectCDP(); await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000); await sleep(900); };
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };

await connectCDP();
await send('Page.reload', { ignoreCache: true }); await sleep(5000);
try { ws.close(); } catch (_) {} await connectCDP();
await waitFor(`!!window.PolyChatDebug && typeof window.PolyChatDebug.getSessions === 'function'`, 25000);
const S = await ev(`(()=>{const o={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('pc.'))o[k]=localStorage.getItem(k);}return o})()`);
fs.writeFileSync(path.resolve('test/.pre-52-backup.json'), JSON.stringify(S));

const active = await ev(`window.PolyChatDebug.getActiveSession()`);
const imported = JSON.parse(await ev(`(()=>{const D=window.PolyChatDebug;const text=JSON.stringify({memories:[
 {title:'导入甲',body:'第一条导入正文',tags:['导入','甲'],sid:${JSON.stringify(active)},autoInject:false,source:'manual'},
 {title:'导入乙',body:'第二条导入正文',tags:['导入'],sid:'missing-session',autoInject:true},
 {title:'',body:'只有正文的导入条目',tags:[]},
 {title:'',body:''}
]});return JSON.stringify(D.importMemoryText(text))})()`));
check('导入 JSON：有效 3 条、无效 1 条、失联会话降为全局', imported.added === 3 && imported.invalid === 1 && await ev(`window.PolyChatDebug.getMemories().filter(m=>!m.draft).length`) === 3, JSON.stringify(imported));
const scanned = JSON.parse(await ev(`(()=>{const ms=window.PolyChatDebug.getMemories().filter(m=>!m.draft);return JSON.stringify(ms.map(m=>({t:m.title,sid:m.sid,auto:m.autoInject,tags:m.tags})))})()`));
check('导入条目字段保留且失去会话的条目归全局', scanned.find((m) => m.t === '导入甲').sid === active && scanned.find((m) => m.t === '导入甲').auto === false && scanned.find((m) => m.t === '导入乙').sid === '' && scanned.find((m) => m.t === '导入乙').auto === true, JSON.stringify(scanned));
const again = JSON.parse(await ev(`(()=>{const D=window.PolyChatDebug;const text=JSON.stringify({memories:[{title:'导入甲',body:'第一条导入正文'}]});return JSON.stringify(D.importMemoryText(text))})()`));
check('重复导入按标题+正文跳过', again.added === 0 && again.skipped === 1 && await ev(`window.PolyChatDebug.getMemories().filter(m=>!m.draft).length`) === 3, JSON.stringify(again));

const exp = JSON.parse(await ev(`(()=>{const t=window.PolyChatDebug.buildMemoryExport('json');const j=JSON.parse(t);return JSON.stringify({kind:j.kind,version:j.version,count:j.count,n:j.memories.length,hasAccount:JSON.stringify(j).includes('accountId'),body:j.memories.some(m=>m.body==='第一条导入正文'),sid:j.memories.find(m=>m.title==='导入甲').sid})})()`));
check('JSON 导出包含版本/计数/正文，不暴露账号字段', exp.kind === 'memory' && exp.version === 1 && exp.count === 3 && exp.n === 3 && !exp.hasAccount && exp.body && exp.sid === active, JSON.stringify(exp));
const md = await ev(`window.PolyChatDebug.buildMemoryExport('md')`);
check('Markdown 导出包含标题/正文/自动关联/关联信息', /# 聚言记忆库导出/.test(md) && md.includes('导入甲') && md.includes('第一条导入正文') && /自动关联：否/.test(md) && /关联：/.test(md), md.slice(0, 120));
const ui = JSON.parse(await ev(`(()=>JSON.stringify({exp:!!document.querySelector('#memExportJson'),md:!!document.querySelector('#memExportMd'),imp:!!document.querySelector('#memImportBtn'),tidy:!!document.querySelector('#memTidy'),file:!!document.querySelector('#memImportFile')}))()`));
check('记忆库导入/导出/整理按钮齐全', ui.exp && ui.md && ui.imp && ui.tidy && ui.file, JSON.stringify(ui));
const beforeFile = await ev(`window.PolyChatDebug.getMemories().filter(m=>!m.draft).length`);
await ev(`(()=>{const f=new File([JSON.stringify({memories:[{title:'文件导入',body:'通过文件选择导入的正文',tags:['文件']}]})],'mem.json',{type:'application/json'});const dt=new DataTransfer();dt.items.add(f);const i=document.querySelector('#memImportFile');i.files=dt.files;i.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
await sleep(900);
const afterFile = await ev(`window.PolyChatDebug.getMemories().filter(m=>!m.draft).length`);
check('文件选择导入链路可用', afterFile === beforeFile + 1 && await ev(`window.PolyChatDebug.getMemories().some(m=>m.title==='文件导入'&&m.body==='通过文件选择导入的正文')`), JSON.stringify({ beforeFile, afterFile }));

// 构造重复条目（同标题/正文/会话）→ 整理合并
await ev(`(()=>{const D=window.PolyChatDebug;const list=D.getMemories();const base=list.find(m=>m.title==='导入甲');list.push({id:'dup-test',title:'导入甲',body:'第一条导入正文',tags:['重复'],sid:base.sid,ts:Date.now(),updatedAt:Date.now(),source:'manual',autoInject:true});return true})()`);
const tidy = JSON.parse(await ev(`JSON.stringify(window.PolyChatDebug.tidyMemories())`));
const afterTidy = JSON.parse(await ev(`(()=>{const ms=window.PolyChatDebug.getMemories().filter(m=>!m.draft&&m.title==='导入甲');return JSON.stringify({n:ms.length,tags:ms[0].tags})})()`));
check('整理重复合并条目并合并标签', tidy.removed === 1 && afterTidy.n === 1 && afterTidy.tags.includes('重复'), JSON.stringify({ tidy, afterTidy }));

// 孤儿：先建会话并写入关联记忆，再删除会话 → 列表/编辑器提示，保存自动转全局
const orphanSid = await ev(`window.PolyChatDebug.newSessionAgg('孤儿会话').id`);
await sleep(400);
const orphanImp = JSON.parse(await ev(`(()=>{const D=window.PolyChatDebug;const text=JSON.stringify({memories:[{title:'孤儿记忆',body:'原会话已删除',tags:[],sid:${JSON.stringify(orphanSid)},autoInject:true}]});return JSON.stringify(D.importMemoryText(text))})()`));
check('创建关联记忆用于孤儿测试', orphanImp.added === 1, JSON.stringify(orphanImp));
await ev(`window.PolyChatDebug.deleteSession(${JSON.stringify(orphanSid)})`); await sleep(500);
check('孤儿识别', await ev(`window.PolyChatDebug.memIsOrphan(window.PolyChatDebug.getMemories().find(m=>m.title==='孤儿记忆'))`));
await ev(`document.querySelector('#memoryBtn').click();true`); await sleep(500);
check('孤儿条目显示提示并可打开编辑器', await ev(`(()=>{const el=[...document.querySelectorAll('#memList [data-mem]')].find(x=>x.textContent.includes('孤儿记忆'));if(!el)return false;el.click();return !document.querySelector('#memOrphanNote').hidden})()`));
await ev(`document.querySelector('#memSave').click();true`); await sleep(500);
check('保存孤儿记忆自动转为全局', await ev(`(()=>{const m=window.PolyChatDebug.getMemories().find(x=>x.title==='孤儿记忆');return !!m&&m.sid===''})()`));
await ev(`document.querySelector('#memoryClose').click();true`);

await ev(`(()=>{const s=${JSON.stringify(S)};Object.keys(localStorage).filter(k=>k.startsWith('pc.')).forEach(k=>localStorage.removeItem(k));Object.entries(s).forEach(([k,v])=>localStorage.setItem(k,v));return true})()`);
await reload();
check('全程无控制台异常', errs.length === 0, errs.slice(0, 3).join(' | '));
console.log('==== ' + pass + ' passed, ' + fail + ' failed ====');
try { ws.close(); } catch (_) {}
process.exit(fail ? 1 : 0);