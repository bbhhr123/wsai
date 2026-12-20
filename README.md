# wsai · WhatsApp 询盘 AI 初筛与接待台

> 独立项目（独立进程 `wsai`、独立端口 `4400`、独立目录 `/opt/wsai`、独立 SQLite `data/wsai.db`、独立日志），不触碰箱包站与 tmbot 任何进程、数据库和文件。
> 仓库：`https://gitee.com/a-whirlwind-of-joy-and-wonder/wsai.git`（Gitee 代码镜像） / `https://github.com/bbhhr123/wsai.git`（GitHub 代码双备份 + 知识库备份分支 `kb-backup`）　域名：`wsai.tmbot.asia`

## 它是什么

把 Facebook 广告点进 WhatsApp 的询盘，7×24 自动接待并做首轮筛选：

1. **Baileys（协议层）**在服务器上以“关联设备 #2”身份连接你的 WhatsApp 号（手机仍是主机），实时收全部新消息，不用浏览器、不用官方 API。
2. 客户消息自动翻成中文给你看；AI 用客户的语言按顺序采集 6 项（市场 / 身份 / 品类 / 数量 / 定制 / 时间）并打分。
3. 打分分级：**A 类**（真批发）→ 立即转人工并在后台标“待跟进”；**B 类** → 继续问，问全交人工；**C 类**（个人/零售量）→ 礼貌收尾。
4. 网页后台（电脑/手机浏览器）：聊天列表、原文+中文译文对话窗、客户卡片、AI 总开关、单会话接管/交还、设置。你输入中文或英文，发送时自动翻成客户语言。
5. 人工接管：你在后台回复、或直接在手机上回复，AI 立刻静默；点“交还 AI”恢复。

## 目录

```
src/
  config.js   配置（.env + 默认值）
  db.js       SQLite：contacts / messages / kv
  llm.js      多供应商 LLM 客户端（翻译 + 对话，并发闸门/缓存/备用回退）
  models.js   模型供应商目录与 Key 管理（智谱 / 豆包 / DeepSeek / 千问 / 自定义）
  kb.js       知识库检索（产品目录 + FAQ）
  screen.js   初筛大脑：提示词、规则打分、红线过滤
  pipeline.js 收消息→入库→翻译→AI；人工发送（自动翻译）
  wa.js       Baileys 网关（配对码 / QR / 重连）
  server.js   Hono API + 静态页面
public/       网页后台（index.html / app.js / style.css）
scripts/build-kb.mjs   从外贸站产品数据生成 data/kb/kb.json
data/kb/kb.json        产品知识库（1327 款，6 品类，80 条 FAQ；不含价格）
docs/方案.md            规划与架构
```

## 本地运行

```bash
npm install
cp .env.example .env        # 填 ADMIN_PASSWORD、LLM_API_KEY
npm run build-kb            # 生成/刷新产品知识库（读 H:/外贸站/data/products.json）
npm start                   # http://127.0.0.1:4400
```

## 服务器部署（隔离）

- 目录 `/opt/wsai`，PM2 进程名 `wsai`，端口 `127.0.0.1:4400`，日志 `/opt/wsai/logs/`
- Nginx 站点 `/etc/nginx/sites-available/wsai`：`wsai.tmbot.asia` → `http://127.0.0.1:4400`，证书 certbot 单独申请
- 数据只在 `/opt/wsai/data/`：`wsai.db`（SQLite）、`auth/`（WhatsApp 登录态）、`media/`（客户图片/文件）
- 备份：每日拷贝 `data/wsai.db` + `data/auth/` 到 `/opt/wsai/backups/`，保留 7 天

## 备份策略（v0.7.31）

- **项目代码双备份**：每次发布同时推送到 Gitee（`origin`）与 GitHub（`github`），使用同一个 annotated tag（版本号、标签名、更新说明一致）。`package.json` 版本号必须与标签一致，发布时先打标签再执行：
  ```bash
  git tag -a v0.7.31 -m "v0.7.31: 更新说明"
  npm run push:dual          # 推送 main + 标签到 Gitee 与 GitHub，并校验两端引用一致
  ```
- **知识库备份（只在 GitHub）**：服务器每次知识库更新（网页增删改 / 补充资料与提示词 / 天贸复盘回灌）后，自动按分类拆分生成 `README.md`、`manifest.json`、分类 JSON、补充资料原文，并由服务器**直接推送**到 GitHub 的 `kb-backup` 分支；Gitee 不再备份知识库。服务器 `.env` 需要 `KB_BACKUP_REPO_URL` 与 `KB_GITHUB_TOKEN`（权限仅限该仓库），凭据只保存在服务器 `.env`（600 权限），不会写入 git config 或日志。
- 不依赖本机定时任务或桥接脚本；本机关机不影响服务器知识库自动备份。

## 接入 WhatsApp

1. 打开 `https://wsai.tmbot.asia`，点右上角“未连接”胶囊
2. 输入要接入的手机号（带国家区号，只填数字）→ 获取 8 位配对码
3. 手机 WhatsApp → 设置 → 已关联的设备 → 关联设备 → 用手机号码关联 → 输入配对码
4. 连接成功后胶囊变“已连接”；此后保持手机 WhatsApp 登录联网即可

## 安全与合规

- 只被动回复主动发消息的客户，**不群发、不主动触达**；出站限速：每条 2–8 秒拟人延迟 + “正在输入”，每日上限 `MAX_OUT_PER_DAY`（默认 300），单会话最多 AI 回复 `MAX_BOT_TURNS`（默认 15）轮。
- 红线：AI 绝不报价格/运费/折扣、不承诺交期、不说定金；对外地址只说 China；模型输出后再过一遍规则过滤。
- Baileys 属非官方协议层，违反 WhatsApp 条款存在低概率封号风险；请遵守上述限速与被动回复原则。