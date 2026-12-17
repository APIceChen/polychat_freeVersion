import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { backupGenerateKey, backupPack, backupUnpack, backupToApi, backupFromApi } = require('../src/services/backup-crypt.js');
let fail = 0;
const check = (name, ok) => { console.log((ok ? 'PASS' : 'FAIL') + ' | ' + name); if (!ok) fail++; };
const key = backupGenerateKey();
const secret = '备份明文-' + Date.now();
const src = { v: 1, savedAt: 1700000000000, data: { history: [{ prompt: secret }] } };
const fileText = backupPack(src, key.publicKey);
const api = backupToApi(fileText);
const back = backupFromApi(api);
const opened = backupUnpack(back, key.privateKey);
check('仓库文件不含明文', !fileText.includes(secret) && fileText.includes('RSA-OAEP-256+A256GCM'));
check('上传再下载的字节能还原 savedAt 和正文', opened.savedAt === src.savedAt && opened.data.history[0].prompt === secret);
let rejected = false;
try { backupUnpack(fileText, backupGenerateKey().privateKey); } catch (_) { rejected = true; }
check('另一把私钥解不开', rejected);
const env = JSON.parse(fileText);
env.ct = Buffer.from('nope').toString('base64');
let broken = false;
try { backupUnpack(JSON.stringify(env), key.privateKey); } catch (_) { broken = true; }
check('改过的密文会被拒绝', broken);
console.log(fail ? fail + ' failed' : 'ok');
process.exit(fail ? 1 : 0);
