# wsai 知识库自动备份（GitHub 专用分支）
接待知识位于 reception 目录，包含商品规格、销售方法草稿及核准历史、精选基础方法与政策快照。通用与行业基础方法按 methods- 文件分别保存。草稿及核准记录以 reception-methods.json 为准。恢复基础方法时应配合同版本的项目代码，文件校验值见 manifest.json。

- 最近备份时间（北京时间）：2026-12-23 14:54
- 本次触发原因：网页知识库增删改
- 备份位置：GitHub 仓库 `bbhhr123/wsai` 的 `kb-backup` 分支（与代码分支分开，互不干扰）
- 自动备份规则：知识库每次在网页端新增 / 修改 / 删除、保存「补充资料与提示词」，或「天贸复盘」回灌新规则后，服务器自动重新生成本目录并直接推送到 GitHub；每次提交都保留历史版本。
- 项目代码仓库每次发布同步双备份到 Gitee 与 GitHub（同一版本号、同一标签、同一更新说明）；知识库只备份到 GitHub。
- 目录说明：
  - `manifest.json`：机器可读清单（库、分类名称、分类 ID、条数、文件路径、版本、更新时间、备注字数）
  - `general/sales_playbook.json`：通用销售谈判库整库原文件
  - `general/categories/`：通用销售谈判库按分类拆分的文件
  - `industry/bags.json`：行业技能库整库原文件
  - `industry/categories/`：行业技能库按分类拆分的文件
  - `notes/kb_notes.md`：知识库「补充知识库资料」原文
  - `notes/extra_prompt.md`：知识库「补充规则（追加 AI 提示词）」原文
  - `products/products.json`：产品库（按行业维护的网页推荐与图片推荐资料）

## 分类清单与下载

### 通用销售谈判库

- 版本：2026-12-23-v15
- 更新时间（北京时间）：2026-12-23T06:14:18.753Z
- 条目总数：593 条（116 个分类）
- 整库文件：[general/sales_playbook.json](general/sales_playbook.json)

| 分类 | 分类 ID | 条数 | 分类文件（可单独下载） |
| --- | --- | ---: | --- |
| 核心原则 | `core` | 16 | [general/categories/core.json](general/categories/core.json) |
| 禁止红线 | `do_not` | 10 | [general/categories/do_not.json](general/categories/do_not.json) |
| 需求诊断 / 提问顺序 | `discovery.order` | 7 | [general/categories/discovery_order.json](general/categories/discovery_order.json) |
| 需求诊断 / 规则 | `discovery.rules` | 10 | [general/categories/discovery_rules.json](general/categories/discovery_rules.json) |
| 买家类型 / 批发商 | `buyer_types.wholesale` | 2 | [general/categories/buyer_types_wholesale.json](general/categories/buyer_types_wholesale.json) |
| 买家类型 / 零售商 | `buyer_types.retailer` | 2 | [general/categories/buyer_types_retailer.json](general/categories/buyer_types_retailer.json) |
| 买家类型 / 品牌商 | `buyer_types.brand` | 2 | [general/categories/buyer_types_brand.json](general/categories/buyer_types_brand.json) |
| 买家类型 / 电商 | `buyer_types.ecommerce` | 2 | [general/categories/buyer_types_ecommerce.json](general/categories/buyer_types_ecommerce.json) |
| 买家类型 / 一件代发 | `buyer_types.dropship` | 2 | [general/categories/buyer_types_dropship.json](general/categories/buyer_types_dropship.json) |
| 买家类型 / 促销礼品 | `buyer_types.promo` | 2 | [general/categories/buyer_types_promo.json](general/categories/buyer_types_promo.json) |
| 买家类型 / 贸易公司 | `buyer_types.trader` | 2 | [general/categories/buyer_types_trader.json](general/categories/buyer_types_trader.json) |
| 买家类型 / 个人自用 | `buyer_types.personal` | 1 | [general/categories/buyer_types_personal.json](general/categories/buyer_types_personal.json) |
| 买家类型 / 小买家 | `buyer_types.small_buyer` | 1 | [general/categories/buyer_types_small_buyer.json](general/categories/buyer_types_small_buyer.json) |
| 目录发送政策 | `catalog_policy` | 6 | [general/categories/catalog_policy.json](general/categories/catalog_policy.json) |
| 报价前提与政策 | `quote_policy` | 9 | [general/categories/quote_policy.json](general/categories/quote_policy.json) |
| OEM / ODM 定制 | `oem_custom` | 8 | [general/categories/oem_custom.json](general/categories/oem_custom.json) |
| 异议处理 / 嫌贵 / 价格 | `objections.price` | 2 | [general/categories/objections_price.json](general/categories/objections_price.json) |
| 异议处理 / 考虑中 | `objections.thinking` | 2 | [general/categories/objections_thinking.json](general/categories/objections_thinking.json) |
| 异议处理 / 样品 | `objections.sample` | 2 | [general/categories/objections_sample.json](general/categories/objections_sample.json) |
| 异议处理 / 信任 | `objections.trust` | 2 | [general/categories/objections_trust.json](general/categories/objections_trust.json) |
| 异议处理 / 对比竞品 | `objections.competitor` | 2 | [general/categories/objections_competitor.json](general/categories/objections_competitor.json) |
| 异议处理 / 不回复 | `objections.no_reply` | 2 | [general/categories/objections_no_reply.json](general/categories/objections_no_reply.json) |
| 异议处理 / 起订量担忧 | `objections.moq` | 3 | [general/categories/objections_moq.json](general/categories/objections_moq.json) |
| 异议处理 / shipping | `objections.shipping` | 2 | [general/categories/objections_shipping.json](general/categories/objections_shipping.json) |
| 异议处理 / 质量担忧 | `objections.quality` | 2 | [general/categories/objections_quality.json](general/categories/objections_quality.json) |
| 异议处理 / delay | `objections.delay` | 2 | [general/categories/objections_delay.json](general/categories/objections_delay.json) |
| 异议处理 / 付款担忧 | `objections.payment` | 2 | [general/categories/objections_payment.json](general/categories/objections_payment.json) |
| 谈判原则 | `negotiation` | 8 | [general/categories/negotiation.json](general/categories/negotiation.json) |
| 贸易术语 | `trade_terms` | 6 | [general/categories/trade_terms.json](general/categories/trade_terms.json) |
| 信任建立 | `trust` | 6 | [general/categories/trust.json](general/categories/trust.json) |
| 跟进原则 | `followup` | 6 | [general/categories/followup.json](general/categories/followup.json) |
| WhatsApp 沟通 | `whatsapp` | 18 | [general/categories/whatsapp.json](general/categories/whatsapp.json) |
| 市场备注 / 欧洲 | `market_notes.europe` | 1 | [general/categories/market_notes_europe.json](general/categories/market_notes_europe.json) |
| 市场备注 / 北美 | `market_notes.north_america` | 1 | [general/categories/market_notes_north_america.json](general/categories/market_notes_north_america.json) |
| 市场备注 / 中东 | `market_notes.middle_east` | 1 | [general/categories/market_notes_middle_east.json](general/categories/market_notes_middle_east.json) |
| 市场备注 / 拉美 | `market_notes.latin_america` | 1 | [general/categories/market_notes_latin_america.json](general/categories/market_notes_latin_america.json) |
| 市场备注 / 俄罗斯 / 独联体 | `market_notes.russia_cis` | 1 | [general/categories/market_notes_russia_cis.json](general/categories/market_notes_russia_cis.json) |
| 市场备注 / 东南亚 | `market_notes.southeast_asia` | 1 | [general/categories/market_notes_southeast_asia.json](general/categories/market_notes_southeast_asia.json) |
| 市场备注 / 非洲 | `market_notes.africa` | 1 | [general/categories/market_notes_africa.json](general/categories/market_notes_africa.json) |
| 客户场景话术 / first_inquiry_ad | `scenarios.first_inquiry_ad` | 1 | [general/categories/scenarios_first_inquiry_ad.json](general/categories/scenarios_first_inquiry_ad.json) |
| 客户场景话术 / vague_info_request | `scenarios.vague_info_request` | 1 | [general/categories/scenarios_vague_info_request.json](general/categories/scenarios_vague_info_request.json) |
| 客户场景话术 / catalog_unqualified | `scenarios.catalog_unqualified` | 1 | [general/categories/scenarios_catalog_unqualified.json](general/categories/scenarios_catalog_unqualified.json) |
| 客户场景话术 / catalog_qualified | `scenarios.catalog_qualified` | 1 | [general/categories/scenarios_catalog_qualified.json](general/categories/scenarios_catalog_qualified.json) |
| 客户场景话术 / price_before_style | `scenarios.price_before_style` | 1 | [general/categories/scenarios_price_before_style.json](general/categories/scenarios_price_before_style.json) |
| 客户场景话术 / quote_qty_only | `scenarios.quote_qty_only` | 1 | [general/categories/scenarios_quote_qty_only.json](general/categories/scenarios_quote_qty_only.json) |
| 客户场景话术 / quote_all_ready | `scenarios.quote_all_ready` | 1 | [general/categories/scenarios_quote_all_ready.json](general/categories/scenarios_quote_all_ready.json) |
| 客户场景话术 / sample_request | `scenarios.sample_request` | 2 | [general/categories/scenarios_sample_request.json](general/categories/scenarios_sample_request.json) |
| 客户场景话术 / moq_question | `scenarios.moq_question` | 1 | [general/categories/scenarios_moq_question.json](general/categories/scenarios_moq_question.json) |
| 客户场景话术 / oem_design | `scenarios.oem_design` | 1 | [general/categories/scenarios_oem_design.json](general/categories/scenarios_oem_design.json) |
| 客户场景话术 / shipping_cost | `scenarios.shipping_cost` | 1 | [general/categories/scenarios_shipping_cost.json](general/categories/scenarios_shipping_cost.json) |
| 客户场景话术 / competitor_cheaper | `scenarios.competitor_cheaper` | 1 | [general/categories/scenarios_competitor_cheaper.json](general/categories/scenarios_competitor_cheaper.json) |
| 客户场景话术 / thinking_later | `scenarios.thinking_later` | 1 | [general/categories/scenarios_thinking_later.json](general/categories/scenarios_thinking_later.json) |
| 客户场景话术 / quality_trust | `scenarios.quality_trust` | 1 | [general/categories/scenarios_quality_trust.json](general/categories/scenarios_quality_trust.json) |
| 客户场景话术 / personal_buyer | `scenarios.personal_buyer` | 1 | [general/categories/scenarios_personal_buyer.json](general/categories/scenarios_personal_buyer.json) |
| 客户场景话术 / small_trial_order | `scenarios.small_trial_order` | 1 | [general/categories/scenarios_small_trial_order.json](general/categories/scenarios_small_trial_order.json) |
| 合规红线 | `compliance` | 5 | [general/categories/compliance.json](general/categories/compliance.json) |
| SOHO 手册 / 原则 | `soho_playbook.principles` | 4 | [general/categories/soho_playbook_principles.json](general/categories/soho_playbook_principles.json) |
| SOHO 手册 / 小单 / 试单 | `soho_playbook.small_trial_orders` | 4 | [general/categories/soho_playbook_small_trial_orders.json](general/categories/soho_playbook_small_trial_orders.json) |
| SOHO 手册 / 无工厂信任建立 | `soho_playbook.trust_without_factory` | 4 | [general/categories/soho_playbook_trust_without_factory.json](general/categories/soho_playbook_trust_without_factory.json) |
| SOHO 手册 / 谈判风格 | `soho_playbook.negotiation_style` | 3 | [general/categories/soho_playbook_negotiation_style.json](general/categories/soho_playbook_negotiation_style.json) |
| SOHO 手册 / 边界 | `soho_playbook.boundaries` | 4 | [general/categories/soho_playbook_boundaries.json](general/categories/soho_playbook_boundaries.json) |
| 痛点分析 / 核心 | `pain_points.core` | 4 | [general/categories/pain_points_core.json](general/categories/pain_points_core.json) |
| 痛点分析 / 按买家类型 / 质量担忧 | `pain_points.by_type.quality` | 2 | [general/categories/pain_points_by_type_quality.json](general/categories/pain_points_by_type_quality.json) |
| 痛点分析 / 按买家类型 / 起订量担忧 | `pain_points.by_type.moq` | 2 | [general/categories/pain_points_by_type_moq.json](general/categories/pain_points_by_type_moq.json) |
| 痛点分析 / 按买家类型 / 信任 | `pain_points.by_type.trust` | 2 | [general/categories/pain_points_by_type_trust.json](general/categories/pain_points_by_type_trust.json) |
| 痛点分析 / 按买家类型 / 嫌贵 / 价格 | `pain_points.by_type.price` | 2 | [general/categories/pain_points_by_type_price.json](general/categories/pain_points_by_type_price.json) |
| 痛点分析 / 按买家类型 / custom | `pain_points.by_type.custom` | 2 | [general/categories/pain_points_by_type_custom.json](general/categories/pain_points_by_type_custom.json) |
| 痛点分析 / 按买家类型 / shipping | `pain_points.by_type.shipping` | 1 | [general/categories/pain_points_by_type_shipping.json](general/categories/pain_points_by_type_shipping.json) |
| 痛点分析 / 按买家类型 / communication | `pain_points.by_type.communication` | 1 | [general/categories/pain_points_by_type_communication.json](general/categories/pain_points_by_type_communication.json) |
| SPIN 提问 / 规则 | `discovery_spin.rules` | 3 | [general/categories/discovery_spin_rules.json](general/categories/discovery_spin_rules.json) |
| SPIN 提问 / 现状提问 | `discovery_spin.situation` | 2 | [general/categories/discovery_spin_situation.json](general/categories/discovery_spin_situation.json) |
| SPIN 提问 / 难点提问 | `discovery_spin.problem` | 2 | [general/categories/discovery_spin_problem.json](general/categories/discovery_spin_problem.json) |
| SPIN 提问 / 暗示提问 | `discovery_spin.implication` | 2 | [general/categories/discovery_spin_implication.json](general/categories/discovery_spin_implication.json) |
| SPIN 提问 / 需求回报提问 | `discovery_spin.need_payoff` | 3 | [general/categories/discovery_spin_need_payoff.json](general/categories/discovery_spin_need_payoff.json) |
| 谈判实战手册 | `negotiation_playbook` | 15 | [general/categories/negotiation_playbook.json](general/categories/negotiation_playbook.json) |
| 买家心理 | `buyer_psychology` | 13 | [general/categories/buyer_psychology.json](general/categories/buyer_psychology.json) |
| 异议处理框架 | `objection_frameworks` | 9 | [general/categories/objection_frameworks.json](general/categories/objection_frameworks.json) |
| 跟进角度 | `followup_angles` | 8 | [general/categories/followup_angles.json](general/categories/followup_angles.json) |
| MOQ 政策 | `moq_policy` | 8 | [general/categories/moq_policy.json](general/categories/moq_policy.json) |
| 样品政策 | `sample_policy` | 6 | [general/categories/sample_policy.json](general/categories/sample_policy.json) |
| 高级需求诊断 | `discovery_advanced` | 12 | [general/categories/discovery_advanced.json](general/categories/discovery_advanced.json) |
| 谈判策略 v7 | `negotiation_tactics_v7` | 14 | [general/categories/negotiation_tactics_v7.json](general/categories/negotiation_tactics_v7.json) |
| 异议话术 v7 | `objection_playbook_v7` | 11 | [general/categories/objection_playbook_v7.json](general/categories/objection_playbook_v7.json) |
| WhatsApp 销售 v7 | `whatsapp_sales_v7` | 8 | [general/categories/whatsapp_sales_v7.json](general/categories/whatsapp_sales_v7.json) |
| 成交推进 | `closing_playbook` | 8 | [general/categories/closing_playbook.json](general/categories/closing_playbook.json) |
| 跟进节奏 | `followup_cadence` | 8 | [general/categories/followup_cadence.json](general/categories/followup_cadence.json) |
| 跨文化沟通 / 南亚 | `cross_culture_v7.south_asia` | 3 | [general/categories/cross_culture_v7_south_asia.json](general/categories/cross_culture_v7_south_asia.json) |
| 跨文化沟通 / 中东 | `cross_culture_v7.middle_east` | 3 | [general/categories/cross_culture_v7_middle_east.json](general/categories/cross_culture_v7_middle_east.json) |
| 跨文化沟通 / 拉美 | `cross_culture_v7.latin_america` | 3 | [general/categories/cross_culture_v7_latin_america.json](general/categories/cross_culture_v7_latin_america.json) |
| 跨文化沟通 / 俄罗斯 / 独联体 | `cross_culture_v7.russia_cis` | 3 | [general/categories/cross_culture_v7_russia_cis.json](general/categories/cross_culture_v7_russia_cis.json) |
| 跨文化沟通 / 非洲 | `cross_culture_v7.africa` | 3 | [general/categories/cross_culture_v7_africa.json](general/categories/cross_culture_v7_africa.json) |
| 跨文化沟通 / 欧洲 | `cross_culture_v7.europe` | 2 | [general/categories/cross_culture_v7_europe.json](general/categories/cross_culture_v7_europe.json) |
| 跨文化沟通 / 北美 | `cross_culture_v7.north_america` | 2 | [general/categories/cross_culture_v7_north_america.json](general/categories/cross_culture_v7_north_america.json) |
| 跨文化沟通 / 东南亚 | `cross_culture_v7.southeast_asia` | 2 | [general/categories/cross_culture_v7_southeast_asia.json](general/categories/cross_culture_v7_southeast_asia.json) |
| SOHO 进阶 | `soho_advanced_v7` | 8 | [general/categories/soho_advanced_v7.json](general/categories/soho_advanced_v7.json) |
| 销冠心态 | `sales_mindset_v7` | 3 | [general/categories/sales_mindset_v7.json](general/categories/sales_mindset_v7.json) |
| 对话原则 v8 | `dialogue_principles_v8` | 10 | [general/categories/dialogue_principles_v8.json](general/categories/dialogue_principles_v8.json) |
| 为什么收集信息 | `why_we_ask_v8` | 6 | [general/categories/why_we_ask_v8.json](general/categories/why_we_ask_v8.json) |
| 谈判对话案例 v8 | `negotiation_dialogues_v8` | 15 | [general/categories/negotiation_dialogues_v8.json](general/categories/negotiation_dialogues_v8.json) |
| 价格异议 v8 | `price_objection_v8` | 10 | [general/categories/price_objection_v8.json](general/categories/price_objection_v8.json) |
| 需求诊断问题 v8 | `discovery_questions_v8` | 10 | [general/categories/discovery_questions_v8.json](general/categories/discovery_questions_v8.json) |
| 成交对话 v8 | `closing_dialogues_v8` | 8 | [general/categories/closing_dialogues_v8.json](general/categories/closing_dialogues_v8.json) |
| 跟进实战 v8 | `followup_playbook_v8` | 10 | [general/categories/followup_playbook_v8.json](general/categories/followup_playbook_v8.json) |
| 付款与信任 v8 | `payment_trust_v8` | 8 | [general/categories/payment_trust_v8.json](general/categories/payment_trust_v8.json) |
| 贸易术语概念 v8 | `trade_terms_v8` | 10 | [general/categories/trade_terms_v8.json](general/categories/trade_terms_v8.json) |
| WhatsApp 对话 v8 | `whatsapp_dialogues_v8` | 12 | [general/categories/whatsapp_dialogues_v8.json](general/categories/whatsapp_dialogues_v8.json) |
| 渠道商 / 品牌商 v8 | `distributor_brand_v8` | 10 | [general/categories/distributor_brand_v8.json](general/categories/distributor_brand_v8.json) |
| 买家心理与跨文化 v8 | `buyer_psychology_culture_v8` | 10 | [general/categories/buyer_psychology_culture_v8.json](general/categories/buyer_psychology_culture_v8.json) |
| 售后复购增长 v8 | `after_sales_growth_v8` | 8 | [general/categories/after_sales_growth_v8.json](general/categories/after_sales_growth_v8.json) |
| AI 语气红线 v8 | `ai_tone_guard_v8` | 16 | [general/categories/ai_tone_guard_v8.json](general/categories/ai_tone_guard_v8.json) |
| 复盘规则（通用销售 / 谈判） | `review_rules` | 17 | [general/categories/review_rules.json](general/categories/review_rules.json) |
| 销售方法论技能包 v9（精炼） / 需求与商机判断 | `skill_methodology_v9.discovery` | 12 | [general/categories/skill_methodology_v9_discovery.json](general/categories/skill_methodology_v9_discovery.json) |
| 销售方法论技能包 v9（精炼） / 重点商机赢单策略 | `skill_methodology_v9.deal_strategy` | 11 | [general/categories/skill_methodology_v9_deal_strategy.json](general/categories/skill_methodology_v9_deal_strategy.json) |
| 销售方法论技能包 v9（精炼） / 消费者心理与营销策略 | `skill_methodology_v9.buyer_psychology` | 13 | [general/categories/skill_methodology_v9_buyer_psychology.json](general/categories/skill_methodology_v9_buyer_psychology.json) |
| 销售方法论技能包 v9（精炼） / 目标客户筛选与触达 | `skill_methodology_v9.target_accounts` | 8 | [general/categories/skill_methodology_v9_target_accounts.json](general/categories/skill_methodology_v9_target_accounts.json) |
| 销售方法论技能包 v9（精炼） / 合规客户沟通话术 | `skill_methodology_v9.compliant_scripts` | 12 | [general/categories/skill_methodology_v9_compliant_scripts.json](general/categories/skill_methodology_v9_compliant_scripts.json) |

### 行业技能库（箱包）

- 版本：2026-12-23-v6
- 更新时间（北京时间）：2026-12-23T06:14:18.753Z
- 条目总数：46 条（4 个分类）
- 整库文件：[industry/bags.json](industry/bags.json)

| 分类 | 分类 ID | 条数 | 分类文件（可单独下载） |
| --- | --- | ---: | --- |
| 箱包术语 / 材质 / 工艺 | `glossary` | 16 | [industry/categories/glossary.json](industry/categories/glossary.json) |
| 箱包对话技巧 | `dialogue_tips` | 15 | [industry/categories/dialogue_tips.json](industry/categories/dialogue_tips.json) |
| 箱包产品卡片纪律 | `product_card_policy` | 5 | [industry/categories/product_card_policy.json](industry/categories/product_card_policy.json) |
| 复盘规则（箱包行业） | `review_rules` | 10 | [industry/categories/review_rules.json](industry/categories/review_rules.json) |

### 补充资料与提示（纯文本原文）

| 内容 | 文件（可单独下载） | 字数 |
| --- | --- | ---: |
| 补充知识库资料 | [notes/kb_notes.md](notes/kb_notes.md) | 0 |
| 补充规则（追加 AI 提示词） | [notes/extra_prompt.md](notes/extra_prompt.md) | 0 |

## 如何按分类下载

1. 在 GitHub 打开仓库 `bbhhr123/wsai`，切到 `kb-backup` 分支，按上表进入对应文件点击「Raw / Download」。
2. 登录 wsai 网页后台 →「知识库」选项卡 → 选中分类 → 点「导出本分类」；点「导出整库」可下载整个通用库或行业库。
3. 分类 JSON 结构：`{ library, libraryName, category:{ id, label, path, count }, exportedAt, items:[...原始条目] }`。
