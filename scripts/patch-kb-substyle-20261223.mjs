// v0.13.2 第二轮模拟复盘补丁：把知识库中残留的“问款式偏好/具体款式”统一改为下一步销售问题
import fs from 'node:fs';
const now = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ');
const edits = [
  {
    file: 'data/kb/sales_playbook.json', version: '2026-12-23-v21',
    repls: [
      [/款式偏好\/数量\/用途/g, '数量/销售渠道/用途'],
      [/再问一个容易回答的品类\/款式或市场问题/g, '再问一个容易回答的问题：品类未知问品类，已知品类问数量/销售渠道/市场'],
      [/改问款式、参考图或用途/g, '改问参考图、用途或销售渠道（不要追问托特/斜挎/单肩等细分款式）'],
      [/问邮编地址\/数量\/款式或推荐2–3款/g, '问邮编地址/数量/参考图或推荐2–3款'],
    ],
  },
  {
    file: 'data/kb/industry/bags.json', version: '2026-12-23-v11',
    repls: [
      [/再问容易回答的品类\/款式或数量问题/g, '再问容易回答的问题：品类未知问品类，已知品类问数量/销售渠道'],
      [/一个轻问题（款式或用途）/g, '一个轻问题（数量、销售渠道或用途）'],
      [/问用途或款式/g, '问用途或销售渠道'],
      [/问款式、参考图或用途/g, '问参考图、用途或销售渠道（不追问托特/斜挎/单肩等细分款式）'],
    ],
  },
];
for (const e of edits) {
  const j = JSON.parse(fs.readFileSync(e.file, 'utf8'));
  let changed = 0;
  for (const r of j.review_rules || []) {
    if (!r || typeof r.rule !== 'string') continue;
    let txt = r.rule;
    for (const [re, to] of e.repls) txt = txt.replace(re, to);
    if (txt !== r.rule) { r.rule = txt; r.updatedAt = now; changed++; }
  }
  if (j.reviewStats) { j.reviewStats.reviewed = (j.review_rules || []).length; if (j.reviewStats.lastReviewAt) j.reviewStats.lastReviewAt = now; }
  j.version = e.version;
  j.updatedAt = now;
  fs.writeFileSync(e.file, JSON.stringify(j, null, 2) + '\n');
  console.log(e.file, '->', e.version, 'rules', (j.review_rules || []).length, 'changed', changed, 'at', now);
  const left = (j.review_rules || []).filter((r) => /具体款式|款式偏好|或款式|款式或|问款式/.test(r.rule || '')).map((r) => r.rule.slice(0, 180));
  if (left.length) console.log('  remaining:', left.length, left);
}