// FileStore 单测（038 P0-T1）：put/list/link/read、二进制拒绝、路径穿越、去重更新
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFileStore } from '../file-store.js';
let pass = 0, fail = 0;
const check = (n, ok, x) => { ok ? pass++ : fail++; console.log((ok ? 'PASS' : 'FAIL') + ' | ' + n + (x ? ' | ' + x : '')); };
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-fs-'));
const store = createFileStore({ getRoot: () => root });

const a = store.put({ name: '报告.pdf', dataUrl: 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4\n\u0000binary').toString('base64'), mime: 'application/pdf', origin: 'upload', session: 's1' });
check('put dataUrl → 资源登记 + pcfile 引用', a.ok && a.file.id && a.uri === 'pcfile://' + a.file.id && fs.existsSync(path.join(root, a.file.relPath)), JSON.stringify(a.file && { id: a.file.id, rel: a.file.relPath }));
check('落盘位置在 .pc-files/', a.ok && a.file.relPath.startsWith('.pc-files/'));
check('list 按 session 过滤', store.list({ session: 's1' }).files.some((f) => f.id === a.file.id) && !store.list({ session: 'sX' }).files.some((f) => f.id === a.file.id));
check('link 返回 absPath', store.link(a.file.id).ok && store.link(a.file.id).absPath.endsWith('报告.pdf'));
const rb = store.read(a.file.id);
check('read 二进制拒绝并带引用', !rb.ok && rb.uri === a.uri && /二进制/.test(rb.error || ''));

const t = store.put({ name: 'note.txt', content: 'hello harness', origin: 'tool-output' });
check('put content → 文本可 read', t.ok && store.read(t.file.id).ok && store.read(t.file.id).content === 'hello harness');
check('文本 read 截断 maxBytes', store.read(t.file.id, 5).content === 'hello');
const t2 = store.put({ name: 'note.txt', content: 'hello harness v2', origin: 'tool-output' });
check('同名新内容登记新版本且 size 正确', t2.ok && t2.file.id && t2.file.id !== t.file.id && t2.file.size === 16, 'id=' + (t2.file && t2.file.id) + ' size=' + (t2.file && t2.file.size));

fs.writeFileSync(path.join(root, 'work.py'), 'print(1)');
const w = store.put({ srcPath: 'work.py', name: 'work.py', origin: 'tool-output' });
check('srcPath 引用工作区文件不复制', w.ok && w.file.relPath === 'work.py' && !fs.existsSync(path.join(root, '.pc-files', w.file.id)));
check('srcPath 去重更新同条目', store.put({ srcPath: 'work.py', name: 'work.py', origin: 'tool-output' }).file.id === w.file.id);

check('name 穿越清洗为 basename', store.put({ name: '../../evil.txt', content: 'x' }).file.name === 'evil.txt');
check('srcPath 越界拒绝', !store.put({ srcPath: '../outside.txt', name: 'x.txt' }).ok);
check('非法文件名拒绝', !store.put({ name: '..', content: 'x' }).ok);
check('空内容拒绝', !store.put({ name: 'empty.txt', content: '' }).ok);

console.log('\nfile-store: ' + pass + ' passed, ' + fail + ' failed');
try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
process.exit(fail ? 1 : 0);
