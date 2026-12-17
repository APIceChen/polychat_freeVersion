/* 云端档案信封。RSA 只能包住一把短密钥，正文用 AES-256-GCM。
   私钥只留在本机保险箱。shortcut: 换机器无法解密，除非以后把私钥用口令包进仓库。 */
'use strict';
const crypto = require('crypto');

function backupGenerateKey() {
  const pair = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
  return { publicKey: pair.publicKey, privateKey: pair.privateKey, kid: backupKid(pair.publicKey) };
}

function backupKid(publicKey) {
  return crypto.createHash('sha256').update(String(publicKey || '')).digest('hex').slice(0, 16);
}

function backupSeal(obj, publicKey) {
  const aesKey = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const ek = crypto.publicEncrypt({
    key: publicKey,
    padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
    oaepHash: 'sha256'
  }, aesKey);
  return {
    v: 1,
    alg: 'RSA-OAEP-256+A256GCM',
    kid: backupKid(publicKey),
    ek: ek.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ct: ct.toString('base64')
  };
}

function backupPack(obj, publicKey) {
  const env = backupSeal(obj, publicKey);
  if (!env.ct || !env.ek || !env.iv || !env.tag || env.data) throw new Error('信封不完整');
  return JSON.stringify(env);
}

function backupOpen(envelope, privateKey) {
  if (!envelope || envelope.alg !== 'RSA-OAEP-256+A256GCM') throw new Error('不是加密云记录');
  let aesKey;
  try {
    aesKey = crypto.privateDecrypt({
      key: privateKey,
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: 'sha256'
    }, Buffer.from(envelope.ek, 'base64'));
  } catch (_) { throw new Error('解密密钥与这份云记录不是一对'); }
  const decipher = crypto.createDecipheriv('aes-256-gcm', aesKey, Buffer.from(envelope.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  const text = Buffer.concat([
    decipher.update(Buffer.from(envelope.ct, 'base64')),
    decipher.final()
  ]).toString('utf8');
  const obj = JSON.parse(text);
  if (!obj || typeof obj !== 'object' || !obj.data) throw new Error('云记录格式不正确');
  return obj;
}

function backupUnpack(fileText, privateKey) {
  let env;
  try { env = JSON.parse(String(fileText || '')); } catch (_) { throw new Error('云记录不是加密信封'); }
  return backupOpen(env, privateKey);
}

/* 与 GitHub / Gitea contents 接口同一条字节路径：文件文本 → base64 上传 → base64 下载 → 文件文本。 */
function backupToApi(fileText) { return Buffer.from(String(fileText), 'utf8').toString('base64'); }
function backupFromApi(b64) { return Buffer.from(String(b64 || ''), 'base64').toString('utf8'); }

module.exports = { backupGenerateKey, backupKid, backupSeal, backupOpen, backupPack, backupUnpack, backupToApi, backupFromApi };
