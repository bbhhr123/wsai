import fs from 'node:fs';

const payload = JSON.parse(fs.readFileSync('logs/review-20261223.json', 'utf8'));
const pf = 'data/kb/sales_playbook.json';
const bf = 'data/kb/industry/bags.json';
const pb = JSON.parse(fs.readFileSync(pf, 'utf8'));
const ind = JSON.parse(fs.readFileSync(bf, 'utf8'));

function ruleText(e) { return typeof e === 'string' ? e : (e && e.rule) || ''; }
function ruleKey(s) { return String(s || '').toLowerCase().replace(/[\s，。；;：:,.!?！？"'“”‘’()（）\-—_/\\]+/g, ''); }
function bigrams(s) { const m = new Map(); for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); } return m; }
function ruleSimilar(a, b) {
  const ka = ruleKey(a), kb = ruleKey(b);
  if (!ka || !kb) return false;
  if (ka === kb || (ka.length >= 12 && kb.length >= 12 && (ka.includes(kb) || kb.includes(ka)))) return true;
  if (ka.length < 8 || kb.length < 8) return false;
  const ma = bigrams(ka), mb = bigrams(kb);
  let inter = 0;
  for (const [g, n] of ma) inter += Math.min(n, mb.get(g) || 0);
  return (2 * inter) / Math.max(1, (ka.length - 1) + (kb.length - 1)) >= 0.62;
}

const baseG = pb.review_rules.slice(0, 18);
const baseI = ind.review_rules.slice(0, 11);
const skipped = [];
for (const r of payload.general_rules) {
  if (baseG.some((e) => ruleSimilar(r, ruleText(e)))) skipped.push('G:' + r.slice(0, 40));
  else baseG.push({ rule: r, type: 'global', severity: 'medium', customer: '全部会话', reviewer: 'MainAgent', reviewedAt: '2026-12-23 17:05', source: 'review-20261223' });
}
for (const r of payload.industry_rules) {
  if (baseI.some((e) => ruleSimilar(r, ruleText(e)))) skipped.push('I:' + r.slice(0, 40));
  else baseI.push({ rule: r, type: 'industry_rule', severity: 'medium', customer: '全部会话（行业）', reviewer: 'MainAgent', reviewedAt: '2026-12-23 17:05', source: 'review-20261223' });
}
pb.review_rules = baseG;
ind.review_rules = baseI;
pb.reviewStats = { ...(pb.reviewStats || {}), lastReviewAt: '2026-12-23 17:05', lastReviewer: 'MainAgent', lastReviewedChats: 40, totalReviewRules: baseG.length };
ind.updatedAt = '2026-12-23 17:05';
pb.updatedAt = '2026-12-23 17:05';
fs.writeFileSync(pf, JSON.stringify(pb, null, 2));
fs.writeFileSync(bf, JSON.stringify(ind, null, 2));
console.log('general', baseG.length, 'industry', baseI.length);
console.log('skipped', skipped);