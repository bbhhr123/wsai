#!/usr/bin/env node
/**
 * v0.7.39 引用图片可见性回归：
 * 1. 前端引用条包含缩略图、媒体地址和定位原消息入口；
 * 2. 后端读取历史消息时按 reply_to.id 回填 type/media；
 * 3. 图片配文、引用方当前文字不被占位符覆盖；
 * 4. 不跨会话复制被引用消息媒体。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
let passed = 0;

function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { passed += 1; console.log(`  ✓ ${name}`); })
    .catch((e) => {
      console.error(`  ✗ ${name}`);
      console.error(e?.stack || e);
      process.exitCode = 1;
    });
}

await check('前端引用条支持图片缩略图、打开原图和跳转原消息', () => {
  const html = read('public/index.html');
  const app = read('public/app.js');
  const css = read('public/style.css');
  for(const asset of ['app.js','style.css','trade.js','trade.css','reception.js']){
    const stamp=crypto.createHash('sha256').update(read('public/'+asset).replaceAll('\r\n','\n')).digest('hex').slice(0,16);
    assert.ok(html.includes('/'+asset+'?v='+stamp+'"'),asset+' content version mismatch');
  }
  for (const token of [
    'function quoteHtmlOf',
    'quote-thumb',
    'data-quote-jump',
    'quoteMediaUrl',
    '/api/media/${encodeURIComponent(q.media)}',
    "closest('[data-quote-jump]')",
    'jumpToMessage(quoteJump.dataset.quoteJump)',
  ]) assert.ok(app.includes(token), `app.js missing ${token}`);
  for (const token of ['.quote.has-visual', '.quote-thumb img', '.quote-body']) {
    assert.ok(css.includes(token), `style.css missing ${token}`);
  }
});

await check('入库与读取链路保存/回填引用媒体字段', () => {
  const dbSrc = read('src/db.js');
  const pipe = read('src/pipeline.js');
  assert.ok(dbSrc.includes('function hydrateMessageQuote'));
  assert.ok(dbSrc.includes("q.type = ref.type || q.type || 'text'"));
  assert.ok(dbSrc.includes('q.media = ref.media || q.media'));
  assert.ok(dbSrc.includes('.map(hydrateMessageQuote)'));
  assert.ok(pipe.includes("type: known?.type || qtype"));
  assert.ok(pipe.includes("media: known?.media || ''"));
  assert.ok(pipe.includes('type: m.type || \'text\''));
});

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-quote-v0739-'));
process.env.DATA_DIR = dataDir;
const dbModule = await import('../src/db.js');
const { addMessage, getMessage, getMessages, db } = dbModule;

try {
  await check('旧图片引用可回填媒体，且保留真实配文/当前回复文字', () => {
    const jid = 'c0136-test@s.whatsapp.net';
    addMessage({ id: 'IMG-CAPTION', jid, dir: 'in', sender: 'customer', type: 'image', text: 'low price item', media: 'low-price.jpg', ts: 10 });
    addMessage({ id: 'IMG-NO-CAPTION', jid, dir: 'in', sender: 'customer', type: 'image', text: '[图片]', media: 'under-15.jpg', ts: 20 });
    addMessage({
      id: 'REPLY-CAPTION', jid, dir: 'in', sender: 'customer', type: 'text', text: 'This is low price item', ts: 30,
      reply_to: JSON.stringify({ id: 'IMG-CAPTION', text: '[图片]', dir: 'in' }),
    });
    addMessage({
      id: 'REPLY-CURRENT-TEXT', jid, dir: 'in', sender: 'customer', type: 'text', text: 'I think it is under 15 rmb', ts: 40,
      reply_to: JSON.stringify({ id: 'IMG-NO-CAPTION', text: '[图片]', dir: 'in' }),
    });

    const list = getMessages(jid, 20);
    const byId = Object.fromEntries(list.map((m) => [m.id, m]));
    const q1 = JSON.parse(byId['REPLY-CAPTION'].reply_to);
    const q2 = JSON.parse(getMessage('REPLY-CURRENT-TEXT').reply_to);

    assert.equal(q1.type, 'image');
    assert.equal(q1.media, 'low-price.jpg');
    assert.equal(q1.text, 'low price item');
    assert.equal(q2.type, 'image');
    assert.equal(q2.media, 'under-15.jpg');
    // 引用条展示的是被引用图片说明；当前消息正文仍在 message.text，不被引用回填覆盖。
    assert.equal(byId['REPLY-CURRENT-TEXT'].text, 'I think it is under 15 rmb');
  });

  await check('不跨会话回填引用媒体', () => {
    addMessage({ id: 'OTHER-IMG', jid: 'other@s.whatsapp.net', dir: 'in', sender: 'customer', type: 'image', text: '[图片]', media: 'secret.jpg', ts: 10 });
    addMessage({
      id: 'CROSS-REPLY', jid: 'main@s.whatsapp.net', dir: 'in', sender: 'customer', type: 'text', text: 'quote', ts: 20,
      reply_to: JSON.stringify({ id: 'OTHER-IMG', text: '[图片]', dir: 'in' }),
    });
    const q = JSON.parse(getMessage('CROSS-REPLY').reply_to);
    assert.notEqual(q.media, 'secret.jpg');
    assert.equal(q.type, undefined);
  });
} finally {
  try { db.close(); } catch {}
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
}

if (process.exitCode) {
  console.error(`qa-v0739 failed after ${passed} passed`);
} else {
  console.log(`qa-v0739 all ${passed} checks passed`);
}
