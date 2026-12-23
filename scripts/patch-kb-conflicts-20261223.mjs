import fs from 'node:fs';
const g = JSON.parse(fs.readFileSync('data/kb/sales_playbook.json', 'utf8'));
const b = JSON.parse(fs.readFileSync('data/kb/industry/bags.json', 'utf8'));
const fixG = {
  10: '客户明确索要 catalog/catalogue/website/画册/产品图/设计图时，不要直接发链接；先用热情、专业的销售话术接住：未说品类就问清大类/用途，已说女包等大类就不再追问细分款式，改问数量/销售渠道等下一步；等客户回应后再给对应分类链接和 1–2 张实拍图，再顺势问一个轻问题。',
  17: '【目录策略·最高优先级】不要主动发目录/官网链接；客户索要目录/画册/官网/设计/实拍图时，先用热情销售话术问清大类/用途（未说品类时），第一轮不能直接发链接；客户已说女包等大类时不要再追问托特/斜挎/单肩等细分款式，改问数量/销售渠道/用途等下一步；客户回应后的下一轮再发对应分类链接+实拍图。客户只聊天未索要资料时绝不主动贴链接。',
};
for (const [i, rule] of Object.entries(fixG)) if (g.review_rules[+i]) g.review_rules[+i].rule = rule;
g.version = '2026-12-23-v20';
g.updatedAt = '2026-12-23 19:24';
fs.writeFileSync('data/kb/sales_playbook.json', JSON.stringify(g, null, 2) + '\n');
const fixB = {
  6: '客户已告知数量（如 50 pcs）时，先热情确认数量并问用途/销售渠道等下一步；如果此前问过品类，下一轮给对应分类链接+1–2张实拍，再问一个轻问题。不要追问托特/斜挎等细分款式，链接没发出去前不要让 catalog 成为空指代，也不能没发链接却问看中目录哪款。',
  8: '箱包客户发“Bag pics and rate”但未说品类时，给一句热情确认 + 问清想看哪类包/用途或请客户发参考图；客户回答大类后再发对应分类链接与实拍图，并问数量/渠道等下一步；不追问细分款式，不能直接甩总目录，也不能只回“稍后回复”的空话。',
  17: '箱包客户说女士包/背包/旅行包时，不要追问托特/斜挎/单肩等细分款式；用热情口语接住并直接问数量、销售渠道或用途等下一步（如 first order 多少件、实体店/网店/批发），等客户看过实拍或主动提款式后再聊细分方向。',
};
for (const [i, rule] of Object.entries(fixB)) if (b.review_rules[+i]) b.review_rules[+i].rule = rule;
const nd = b.negotiation_dialogues_v8;
if (nd && Array.isArray(nd) && nd[10] && typeof nd[10] === 'string') {
  nd[10] = nd[10].replace('先用销售话术问清想看哪类包/具体款式/用途和目标市场，客户回答后再按需求给最相关分类链接或挑两三款', '先用销售话术问清想看哪类包/用途和目标市场（客户说了大类就不再追问细分款式，改问数量/渠道），客户回答后再按需求给对应分类链接+实拍');
}
b.version = '2026-12-23-v10';
b.updatedAt = '2026-12-23 19:24';
fs.writeFileSync('data/kb/industry/bags.json', JSON.stringify(b, null, 2) + '\n');
console.log('patched conflicts', g.version, b.version);