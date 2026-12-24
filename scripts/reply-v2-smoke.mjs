// v2.0 接入隔离冒烟：配置元数据、保留个人回复、素材变量回填、待办抑制、待审不自动外发
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const root = process.cwd();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wsai-v2-smoke-'));
const sourceDir = process.env.WSAI_REPLY_SOURCE_DIR || path.resolve(root, '..', 'WSAI-销售回复库-GPT内容定稿-v2.0');
Object.assign(process.env, { DATA_DIR: tmp, WSAI_REPLY_SOURCE_DIR: sourceDir, WSAI_KB_FILE: path.join(root, 'data/kb/kb.json'), LLM_API_KEY: 'disabled', LLM_BASE_URL: 'https://offline.invalid', WSAI_UI_FIXTURE: '1', KB_BACKUP_DISABLE: '1' });
globalThis.fetch = async () => { throw Error('QA offline'); };
const db = await import('../src/db.js');
const store = await import('../src/replystore.js');
const brain = await import('../src/replybrain.js');
const results = []; const assert = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); if (!ok) console.error('FAIL', name, detail); };
store.initReplyConfig(true);
const meta = store.getReplyMeta();
assert('meta.sceneRules=180', (meta.sceneRules || []).length === 180, String((meta.sceneRules || []).length));
assert('meta.dedupRules=16', (meta.dedupRules || []).length === 16, String((meta.dedupRules || []).length));
assert('meta.legacyFaq=255', (meta.legacyFaqArchive || []).length === 255, String((meta.legacyFaqArchive || []).length));
const p1 = store.previewImport('default', { sourceDir });
assert('previewImport 540 new', p1.ok && p1.counts.new === 540 && p1.counts.conflict === 0, JSON.stringify(p1.counts));
store.commitImport('default', { importId: p1.import_id, sourceDir });
const all = store.searchCards('default', { pageSize: 600 });
assert('imported 540', all.total === 540, String(all.total));
const b046 = store.getCard('default', 'B046-A'); const g089a = store.getCard('default', 'G089-A');
assert('v2 fields stored', b046 && b046.content_version === '2.0' && b046.editorial_status === 'final' && b046.status === 'seed_review' && !b046.auto_send, JSON.stringify({ cv: b046?.content_version, es: b046?.editorial_status, st: b046?.status, as: b046?.auto_send }));
assert('internal action sendable=0', !!g089a && g089a.sendable === false && g089a.action_type === 'stop_contact', JSON.stringify({ sendable: g089a?.sendable, scope: g089a?.scope }));
// 保留个人回复：建一张用户卡，重导不应删除/覆盖
const mine = store.createCard('default', { title_zh: '个人卡', zh: '您好', en: 'Hello', status: 'active', scope: 'general', keywords: [], guards: [], required_variables: [] }, 1);
const p2 = store.previewImport('default', { sourceDir });
assert('reimport unchanged 540 + local not deleted', p2.ok && p2.counts.unchanged === 540 && p2.counts.update === 0 && p2.counts.deletedLocally === 0, JSON.stringify(p2.counts));
assert('personal card remains', !!store.getCard('default', mine.id));
const base = Date.now() - 3600000;
const jid = 'sid_v2_smoke@s.whatsapp.net';
db.touchContact(jid, 'Smoke Buyer', ''); db.updateContact(jid, { name: 'Smoke Buyer', status: 'ai', ai_followup_on: 1, ai_followup_hold: 0, needs_human: 0 });
const turn = (text, i = 0) => ({ id: `sm_${i}`, jid, dir: 'in', sender: 'customer', type: 'text', text, ts: base + i * 1000 });
// T001 场景：未说品类要图价 → B046-A
let rec = brain.recommendLocal('default', { customer_id: jid, turns: [turn('Hi', 1), turn('Pics and prices?', 2)], evidence: {} });
const ids = rec.candidates.map((c) => c.id);
assert('T001 B046-A top3', ids.includes('B046-A'), JSON.stringify(ids));
assert('seed_review never outbound_allowed', rec.candidates.every((c) => c.status !== 'seed_review' || c.outbound_allowed === false));
// 素材变量回填：G013-A 分类链接
store.patchSettings('default', { assets: { catalog_url: 'https://example.test/catalog.pdf', categories: { 'travel-bags': { label: 'Travel Bags', url: 'https://example.test/travel-bags', approved: true } }, products: { 'TG-01': { label: 'TG-01', url: 'https://example.test/tg01', images: ['https://example.test/tg01-1.jpg'], approved: true }, 'TG-02': { label: 'TG-02', url: 'https://example.test/tg02', images: ['https://example.test/tg02-1.jpg'], approved: true } } } });
store.patchSettings('default', {}, { approve: ['assets'] });
const evAsset = { 'policy.allow_requested_category_now': { state: 'true', value: 'yes' }, 'selection.category_label_en': { state: 'true', value: 'Travel Bags' }, 'selection.category_label_zh': { state: 'true', value: '旅行包' }, 'selection.product_label': { state: 'true', value: 'TG-01' } };
const draft1 = brain.createDraftFromCard('default', { card_id: 'G013-A', customer_id: jid, turns: [turn('show travel bags', 1)], evidence: evAsset });
assert('G013-A asset.category_url rendered', /https:\/\/example\.test\/travel-bags/.test(draft1.draft.en_text) && draft1.draft.en_text.includes('Travel Bags') && !draft1.validation.errors.some((e) => /占位符|未填充/.test(e)) && draft1.validation.errors.some((e) => /待复核/.test(e)), JSON.stringify({ en: draft1.draft.en_text, err: draft1.validation.errors }));
// T003：600 件 + 请求品类已批准 → B047-C 入选且含600
const ev3 = { 'order.quantity_confirmed': { state: 'true', value: '600' }, 'order.quantity': { state: 'true', value: '600' }, 'policy.allow_requested_category_now': { state: 'true', value: 'yes' } };
rec = brain.recommendLocal('default', { customer_id: jid, turns: [turn('We need 600 pieces total', 3), turn('Show two travel bags with prices', 4)], evidence: ev3 });
const ids3 = rec.candidates.map((c) => c.id);
assert('T003 B047-C top3', ids3.includes('B047-C'), JSON.stringify(ids3));
const d3 = brain.createDraftFromCard('default', { card_id: 'B047-C', customer_id: jid, turns: [turn('We need 600 pieces total', 3), turn('Show two travel bags with prices', 4)], evidence: ev3 });
assert('B047-C renders 600 with pair images', d3.draft.en_text.includes('600') && d3.assets.length === 2, JSON.stringify({ en: d3.draft.en_text, assets: d3.assets.length }));
// 报价待办进行中：B060-C 入选，G042 数量追问被抑制
const jid2 = 'sid_v2_quote@s.whatsapp.net'; db.touchContact(jid2, 'Quote Buyer', ''); db.updateContact(jid2, { name: 'Quote Buyer', status: 'ai', ai_followup_on: 1, ai_followup_hold: 0 });
store.createTask('default', { customer_id: jid2, type: 'quote', reason: 'quote checking' }, 1);
const ev8 = { 'selection.product_selected': { state: 'true', value: 'B060' }, 'selection.product_label': { state: 'true', value: 'B060' } };
rec = brain.recommendLocal('default', { customer_id: jid2, turns: [turn('Quote that model please', 5), turn('Still waiting', 6)], evidence: ev8 });
const ids8 = rec.candidates.map((c) => c.id);
assert('T008 B060-C top3', ids8.includes('B060-C'), JSON.stringify(ids8));
assert('T008 forbidden G042 suppressed', !ids8.some((x) => x.startsWith('G042')), JSON.stringify(ids8));
const d8 = brain.createDraftFromCard('default', { card_id: 'B060-C', customer_id: jid2, turns: [turn('Quote that model please', 5)], evidence: ev8 });
assert('B060-C renders product label', /The quote for B060 is still being checked/.test(d8.draft.en_text), d8.draft.en_text);
// 草稿编辑：改中文不自动覆盖英文，模拟翻译候选不直接替换
const d = d8.draft; const upd = store.updateDraft('default', d.id, { zh_text: '报价还在核对中，确认后我会发你。' }, 1);
assert('zh edit does not auto change en', upd.en_text === d.en_text && upd.pairing_status !== 'paired', JSON.stringify({ en: upd.en_text, pair: upd.pairing_status }));
const tr = brain.translateSim(upd.zh_text, { from: 'zh', to: 'en' });
assert('sim translation returns candidate only', typeof tr.text === 'string' && tr.text.length > 0 && store.getDraft('default', d.id).en_text === d.en_text, tr.text);
const summary = { at: new Date().toISOString(), source: sourceDir, passed: results.filter((r) => r.ok).length, total: results.length, results };
console.log(JSON.stringify(summary, null, 2));
if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify(summary, null, 2));
try { db.db.close(); } catch {}
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
process.exit(results.every((r) => r.ok) ? 0 : 1);


