// 仅供本地 UI 布局测试：向独立 DATA_DIR 写入包含极端长度的样例数据（不连接/不修改线上数据库）
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../src/config.js';
import * as db from '../src/db.js';

fs.mkdirSync(config.mediaDir, { recursive: true });
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
fs.writeFileSync(path.join(config.mediaDir, 'ui-fixture.png'), png);

db.setSetting('ai_global', '0');
db.setSetting('llm_model_chat', 'zhipu|glm-5.3-flash');
db.setSetting('llm_model_translate', 'zhipu|glm-5.3-flash');
db.setSetting('company', JSON.stringify({
  name: 'Orient Carry Bags Manufacturing Co., Ltd.',
  website: 'orientcarry.com',
  address: 'China',
  intro: 'Bag manufacturer and export partner based in China. OEM/ODM supported.',
  moqNote: '混色/定制款以业务员确认为准',
  payment: '100% before shipment',
  shipping: 'Worldwide shipping; freight quoted after details confirmed',
}));

const jid = '923001234567@s.whatsapp.net';
const jid2 = '8613800138000@s.whatsapp.net';
db.touchContact(jid, 'Muhammad Shafiq Sandhu Long Business Name', '');
db.updateContact(jid, {
  first_name: 'Muhammad Shafiq', last_name: 'Sandhu Long Business Name',
  name: 'Muhammad Shafiq Sandhu Long Business Name', country: 'Pakistan', country_code: 'PK', tz: 'Asia/Karachi',
  lang: 'en', grade: 'A', score: 9.5, status: 'ai', needs_human: 1, unread: 12,
  tags: 'VIP,批发客户,已加好友,高意向,展会客户,长期合作,需要定制,重点跟进',
  note: 'Long note: customer asked for backpack catalog, OEM logo, custom woven label, packing details, target price under USD 30, and delivery to a very long street address in Karachi.',
  stage: 'quoted', deal_value: 128000, follow_up_at: Date.now() - 3600000,
  follow_up_note: 'Send updated quotation with freight and confirm logo position, packaging, sample policy and payment terms.',
  summary: '高意向批发客户，正在比较三款双肩包，需要 OEM logo、织标和定制包装；已发目录和报价单，等待确认数量与运费。' + ' Very long summary tail to verify wrapping and clamp behavior.',
  bot_turns: 8,
});
db.touchContact(jid2, '王小明', '');
db.updateContact(jid2, {
  name: '王小明', country: '中国', country_code: 'CN', tz: 'Asia/Shanghai', lang: 'zh',
  grade: 'B', score: 6.5, status: 'human', needs_human: 1, unread: 2,
  tags: '已加好友,待报价', note: '需要定制包装和吊牌', stage: 'contacted', deal_value: 25000,
  summary: '客户询价中，需要确认款式和数量。',
});

const now = Date.now();
const msgs = [
  ['in', 'customer', 'text', 'Hello, I am interested in your travel backpack and laptop backpack. Could you please send me your catalog and best price for 500 pcs with custom logo?', ''],
  ['out', 'ai', 'text', 'Thanks for reaching out! Sure — so I can send you the right styles, which type of bags are you looking for, and roughly what quantity do you need? Here is a very long unbroken URL for layout testing: https://orientcarry.com/en/c/catalog?utm_source=whatsapp&utm_medium=referral&utm_campaign=long_unbroken_link_layout_test_1234567890', ''],
  ['in', 'customer', 'text', 'This waterproof backpack and the other model with USB charging port. 500 pcs. Custom logo and woven label. Ship to 75800 Karachi Pakistan.', ''],
  ['in', 'customer', 'image', 'Could you check this bag? This caption is intentionally long to test how a media caption wraps inside a narrow mobile chat bubble without overflowing the screen. ' + 'ABC1234567890'.repeat(5), 'ui-fixture.png'],
  ['out', 'ai', 'image', 'City Travel Backpack — Waterproof Laptop Backpack\nhttps://orientcarry.com/en/p/city-travel-backpack', 'ui-fixture.png'],
  ['in', 'customer', 'document', 'Please check this specification sheet for custom logo and packaging.', 'ui-fixture.png'],
  ['out', 'human', 'text', 'Sure, we can customize the logo and woven label. Please confirm the order quantity and delivery address so I can prepare the quotation for you.', ''],
  ['in', 'customer', 'text', '500 pcs. 75800 Karachi Pakistan. What is your best price in USD?', ''],
  ['out', 'ai', 'text', 'Okay, please wait a moment — I will prepare the quotation for you.', ''],
  ['in', 'customer', 'audio', '[语音 00:12]', ''],
  ['in', 'customer', 'text', 'This is a very long unbroken token for overflow testing: AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', ''],
  ['out', 'human', 'text', '您好，这款包可以定制logo，数量500个可以给您报个优惠价。', ''],
  ['in', 'customer', 'video', '[视频]', ''],
];
msgs.forEach((m, i) => {
  const [dir, sender, type, text, media] = m;
  const id = `ui-fixture-msg-${i}`;
  const ts = now - (msgs.length - i) * 60000;
  db.addMessage({
    id, jid, dir, sender, type, text, media,
    ts, wa_ts: ts, ack: dir === 'out' ? (i % 4) : 0, ack_ts: ts,
    translated: (dir === 'in' && type === 'text' && i % 2 === 0) ? '这是一条用于布局测试的中文翻译：客户询价并询问运费和定制细节。' : '',
    meta: sender === 'human' && i === 6 ? JSON.stringify({ human: 1, translated: 1, srcLang: 'zh', tgtLang: 'en' }) : (type === 'document' ? JSON.stringify({ fileName: 'very-long-specification-document-name-for-custom-backpack-packaging-2026.pdf' }) : ''),
    reply_to: i === 7 ? JSON.stringify({ id: 'ui-fixture-msg-6', text: 'Please confirm the order quantity and delivery address', dir: 'out', sender: 'human' }) : '',
    reaction: i === 2 ? '👍' : '', starred: i === 0 ? 1 : 0, pinned: i === 1 ? 1 : 0,
  });
});
db.bumpLastTs(jid, now);
db.bumpLastTs(jid2, now - 3600000);
db.addEvent(jid, 'handoff', '报价信息已齐（款式+数量+真实地址+邮编），已停止 AI 托管并转人工，等待制作报价单');
db.addEvent(jid, 'note', '这是一条很长的客户沟通记录，用于测试客户资料面板里的时间线换行和滚动显示效果。\nSecond line with a long URL: https://orientcarry.com/en/p/city-travel-backpack?ref=timeline&long_param=1234567890');

const longItem = 'City Travel Backpack — Waterproof Laptop Backpack with USB Charging Port, Large Capacity Business Daypack';
const doc1 = db.saveDoc({
  type: 'quotation', customer_jid: jid, customer_name: 'Muhammad Shafiq Sandhu Long Business Name', customer_company: 'Karachi Import & Export Trading Company (Pvt.) Ltd.',
  customer_country: 'Pakistan', customer_phone: '+92 300 1234567', customer_email: 'purchasing.department@karachi-import-export-example.com',
  currency: 'USD', base_currency: 'CNY', fx_rate: 7.15, fx_source: 'open.er-api.com', fx_ts: now,
  incoterm: 'CIF', port: 'Karachi Port', valid_until: '2027-01-15', payment: '100% before shipment', lead_time: '25-35 days after confirmation',
  notes: 'Packing: individual polybag + export carton. Custom logo and woven label confirmed. This is a long remark line used to test wrapping inside the quotation editor and print page on mobile screens.',
  items: [
    { desc: longItem, spec: '600D Oxford / 20L / custom logo / woven label / USB port / black', qty: 300, unit: 'pcs', price_cny: 30 },
    { desc: 'Laptop Backpack with Custom Packaging', spec: 'Nylon / 15.6 inch / OEM logo / gift box', qty: 200, unit: 'pcs', price_cny: 42.5 },
  ],
  freight_cny: 850, freight: 850,
});
db.saveDoc({
  type: 'pi', customer_jid: jid, customer_name: 'Muhammad Shafiq Sandhu Long Business Name', customer_company: 'Karachi Import & Export Trading Company (Pvt.) Ltd.',
  customer_country: 'Pakistan', currency: 'EUR', base_currency: 'CNY', fx_rate: 7.85, fx_source: 'open.er-api.com', fx_ts: now,
  incoterm: 'FOB', port: 'Shanghai', valid_until: '100% before shipment', payment: '100% before shipment', lead_time: 'To be confirmed',
  notes: 'Proforma invoice for advance payment.', items: [{ desc: longItem, spec: 'Black / 500 pcs total', qty: 500, unit: 'pcs', price_cny: 28.8 }], freight_cny: 0,
});
db.saveDoc({ type: 'quotation', customer_name: 'Short Name', customer_country: 'United States', currency: 'USD', incoterm: 'FOB', items: [{ desc: 'Tote Bag', qty: 100, unit: 'pcs', price: 3.5 }], freight_cny: 0 });

console.log('seeded', { jid, jid2, doc1: doc1.id, total: db.contactStats().total, docs: db.listDocs().length });