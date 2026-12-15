# OpenMausBot Agent 能力清单

> 生成时间：2026-12-03 · 工作区 `F:\project\OpenMausBot` · 数据目录 `C:\Users\202605\.openmausbot`
> 口径：**以本机实装为准**（代码 + `config.json` + `panel-tools.json` + `bots.json` + `mcp-health.json`），不写"官方文档里应该有"的东西。
> 复核命令见文末第 11 节。

---

## 0. 一页速览

| 维度 | 数量 | 说明 |
| --- | --- | --- |
| 引擎（driver） | 6 类 | Claude / Codex / Grok CLI / Antigravity(Gemini) / Pi、opencode 等 ACP CLI / OpenAI 兼容端点 |
| 自有工具服务器（agents） | 1 个，27–39 个工具 | 每轮注入，43–57 KB JSON；可按角色与工具组裁剪 |
| 自带 MCP 服务器 | 5 个 | `browser`、`computer`、`data`、`email`、`device`（手机） |
| 已导入面板工具 | **13 个** | 全部已绑定到助手，见第 4 节 |
| 已注册外部 MCP 服务器 | **12 个** | 其中 11 个健康，`hctool-jianying-ai-studio` 握手失败 |
| 工作区助手（Bot） | 7 个 | 运营部 2 / 营销部 3 / 支撑部 1 / 未分组 1 |
| 技能（Skill） | 8 个（+2 个仓库开发技能） | 见第 6 节 |
| 统一模型 | `openaiCompat` / `DeepSeek-V4.1-Flash` | 7 个助手全部一致 |
| 默认审批级别 | Full access（本机） | 托管企业工作区默认 Ask |

---

## 1. 能力分层

```
┌──────────────────────────────────────────────────────────────┐
│ 能力域（业务语义）  记忆 / 任务线程 / 团队协作 / 日程会议 /        │
│                     自动化 routine / 看板 / 页面发布 / 图像 /      │
│                     语音 / 电话 / 云电脑 / 连接器 / 研究          │
├──────────────────────────────────────────────────────────────┤
│ 工具层（模型可见）  agents(自有 27–39) + browser + computer +     │
│                     data + email + device + 外部 MCP + 面板工具   │
├──────────────────────────────────────────────────────────────┤
│ 引擎层（真正干活的） Claude / Codex / Grok / Antigravity / ACP /  │
│                     OpenAI 兼容（本机为 DeepSeek-V4.1-Flash）     │
└──────────────────────────────────────────────────────────────┘
```

三层之间只有一条通道：每轮对话由宿主（harness）给引擎注入一份 **MCP 工具清单 + 一次性能力令牌**，引擎只能通过这个清单动宿主。见 `server/harness-mcp-proxy.ts`、`server/harness-mcp-request.ts`。

---

## 2. 引擎层

| 引擎 | 形态 | 说明 |
| --- | --- | --- |
| Claude | 本地 CLI，stream-JSON | 原生 Read/Grep/Glob 等工具，`native:*` 选择器可裁剪 |
| Codex | 本地 CLI，JSON-RPC | 自带审批与 MCP 挂载，工具名与 Claude 不同 |
| Grok CLI | 本地 CLI，ACP | 需 `search_tool` / `use_tool` 两个查找器才能用 MCP |
| Antigravity（Gemini） | 本地 CLI | Google 账号登录，模型目录由 CLI 提供 |
| Pi / opencode / Cursor / ZCode / 自定义 ACP | `customAcp`，任意 ACP CLI | 零代码接入：`config.cli` 一条命令即可 |
| OpenAI 兼容端点 | HTTP | DeepSeek、Qwen、Moonshot、Groq、Cerebras、Mistral、Meta Muse、OpenRouter、Ollama、LM Studio、Azure、Bedrock… |

- 本机 7 个助手统一走 `openaiCompat` + `DeepSeek-V4.1-Flash`。
- 每个助手可单独换模型（`modelSelection`），会话级还能再覆盖。
- 未知 driver 只会显示 unavailable，不会让整队崩掉。

---

## 3. 内置工具层

### 3.1 agents 服务器（OpenMausBot 自有工具）

每轮注入 27–39 个工具。核心集（`CORE_TOOLS`，`server/drivers/agents-tool-groups.ts`）按用途分组：

| 组 | 工具 |
| --- | --- |
| 通信与协作 | `message_person`、`post_to_room`、`post_to_thread`、`coordinate_bots`、`assignment_status`、`list_bots`、`list_rooms`、`list_room_targets`、`create_room`、`manage_room` |
| 线程 | `list_threads`、`start_thread`、`close_thread`、`rename_thread`、`set_main_thread`、`retry_thread`、`burst`、`session_search`、`session_read` |
| 计算机 | `select_computer`、`list_shared_computers`、`shared_computer`、`ask_for_computer`、`reset_cloud_computer`、`vm_exec` |
| 模型与用量 | `list_models`、`usage_limits`、`list_capabilities` |
| 设置与身份 | `app_settings`、`mcp_server`、`request_credential`、`request_sign_in`、`fill_login`、`propose_profile`、`propose_model`、`propose_team_memory`、`propose_team_setup`、`propose_bot_deletion`、`create_bot`、`list_team_setup`、`list_team_library`、`report_bug` |
| 自动化 | `trigger`、`trigger_info`、`delete_trigger`、`wait_until`、`list_waits`、`cancel_wait`、`check_back`、`run_workflow`、`workflow_edit`、`board_add`、`board_list`、`board_update` |
| 页面与发布 | `show_html`、`publish_page`、`unpublish_page`、`publish_app`、`check_app_hosting`、`share`、`show_widget`、`create_options_card` |
| 图像 | `generate_image`、`edit_image` |
| 会议 | `join_meeting`、`leave_meeting`、`meeting_status`、`post_in_meeting_chat`、`post_meeting_notes` |
| 研究 | `x_search`、`research_search`、`research_call`、`research_endpoint` |
| 记忆 | `memory_update`、`memory_log` |
| 技能 | `skills_list`、`skill_manage` |
| 辅助 | `decide`、`extract`、`what_changed`、`tool_result_read`、`attach_file`、`send_voice_note`、`list_unread_notifications`、`mark_notifications_read` |
| 工具桥（可选） | `find_tool`、`use_tool` |

要点：

- 部分工具一个名字带多个动作，选择器可按动作名单独裁剪（`trigger` → `create_trigger` / `manage_trigger`，`show_html` → `update_html` 等），见 `docs/tool-selection.md`。
- 工具组开关（每助手）：`meetings` / `data` / `pages` / `images` / `email`，省下的 token 约 900 / 1600 / 1500 / 480 / 1300。关掉只是不发定义，**不是权限变更**。
- 工具桥 `find_tool` + `use_tool` 把清单从 43–57 KB 压到 14.5–15.4 KB（-65%~-74%），默认关闭，本地模型自动开启。

### 3.2 自带 MCP 服务器

| 服务器 | 工具 | 数量 | 备注 |
| --- | --- | --- | --- |
| `browser` | `agent_browser_status / open / navigate / snapshot / read / screenshot / click / fill / type / press / select / check / hover / drag / scroll / upload / wait / eval / dialog / tabs / close` + `restart_browser` | 22 | 真实 Chrome 会话，可复用登录态、跑 CDP |
| `computer` | Cua Driver 0.41.3 全套屏幕工具（点击、输入、滚动、窗口、截图、批处理）+ `computer_list_files / read_file / write_file / make_folder …` | 57–66 | 维护类工具与批处理不给模型（`server/computer-tool-list.ts`）；本机文件读 10 MB / 写 25 MB |
| `data` | `data_describe`、`data_load`、`data_sql`、`data_show`、`data_export` | 5 | 本地 SQL/BI，图表与看板，`data_sql` 走只读沙箱 |
| `email` | `EMAIL_LIST_MAILBOXES`、`EMAIL_LIST_MESSAGES`、`EMAIL_SEARCH_MESSAGES`、`EMAIL_READ_MESSAGE`、`EMAIL_SEND_MESSAGE` | 5 | 只有 SEND 是写操作；单次参数上限 900 000 字节，内联图 ≤4 张 / 256 KiB |
| `device`（手机） | `PHONE_SEND_MESSAGE`、`PHONE_SEND_WHATSAPP`、`PHONE_LIST_EVENTS`、`PHONE_CREATE_EVENT`、`PHONE_FIND_FREE_TIME`、`PHONE_SEARCH_CONTACTS`、`PHONE_RUN_SCENE`、`PHONE_GET_LOCATION`… | 23 | 经手机中继，含发件等待（最长 9 分钟）与重连窗口 |

超时预算（`server/harness-budget.ts`）：普通调用代理等 130 s、宿主 120 s；云电脑复制 9 分钟；设备调用 705 s。

### 3.3 外部 MCP 与连接器

- 工作区级 MCP 注册表：`config.json → mcpServers`，按助手勾选后进工具清单。
- Composio 连接器：`config.json → composio`（已配 `apiKey` + `userId` + `sessionId`），提供 OAuth 类 SaaS 应用工具。
- 目录/发现：`mcp-app-catalog.json`（记录每个服务器是否支持 MCP Apps / UI 扩展）。

---

## 4. 已导入的面板工具（13 个）

注册表：`C:\Users\202605\.openmausbot\panel-tools.json`；每个工具落在 `panel-tools\<id>\`，入口 `panel.js` + `panel.css`，位置统一为面板栏 `before-computer`。

| # | 面板工具 | 版本 | 能力标签 | 自带 MCP 服务器 | 服务地址 | 导入时间 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | GEOFlow | 0.1.5 | geo-content-production, ai-visibility | — | `127.0.0.1:18080/geo_admin/dashboard` | 11-30 |
| 2 | GEO诊断 | 0.2.0 | geo-audit, content-diagnosis, ai-visibility, crawler-access | `geo-diagnosis` | 面板内置服务 | 11-30 |
| 3 | 自媒体采集 | 0.1.0 | content-harvest, lead-mining | `hctool-media-harvest` | `127.0.0.1:8790` | 12-01 |
| 4 | 商家线索 | 1.1.1 | poi-lead-generation | （`hctool-poi-hunter`） | 面板内置 | 12-01 |
| 5 | 合同风险审查 | 1.0.0 | contract-risk-review | （`hctool-contract-guard`） | 面板内置 | 12-01 |
| 6 | LBS 商机分析 | 1.0.0 | local-business-analysis | （`hctool-lbs-miner`） | 面板内置 | 12-01 |
| 7 | 门店选址 | 1.0.0 | site-selection-analysis | （`hctool-landingsite`） | 面板内置 | 12-01 |
| 8 | 账号监控 | 0.2.0 | comment-monitoring | （`hctool-comment-watch`） | 面板内置 | 12-02 |
| 9 | 抖转微 | 1.0.0 | traffic-routing, compliance-audit | （`hctool-douyin2wx`） | 面板内置 | 12-02 |
| 10 | 抖音运营 | 0.2.0 | douyin-operations | — | 面板内置 | 12-02 |
| 11 | 私信中心 | 1.0.0 | direct-message-hub | — | 面板内置 | 12-02 |
| 12 | 项目中枢 | 0.2.0 | project-management, task-tracking, team-roster | `project-hub` | 本机 MCP/HTTP | 12-02 |
| 13 | 数字人口播 | 1.0.0 | digital-human-video | `digital-human-studio` | 本机生成服务 | 12-02 |

`hostCapabilities: ["model"]` 的 6 个（GEOFlow、账号监控、抖转微、私信中心、项目中枢、数字人口播）可以反向调用宿主模型做改写/判定，其余纯本地计算。

本机服务由宿主托管：工具在自己的 `manifest.json` 里用 `services` 声明启动命令、工作目录与就绪地址，宿主启动后按
当前分配拉起、探活、崩了重试三次，退出时收掉（`server/panel-tool-services.ts`），不需要谁先手动 `pnpm serve`。
现在声明了服务的是项目中枢（`node service/index.mjs`，`F:/tools/project-hub`，`127.0.0.1:8791`）；其余工具的地址仍由
各自进程或 MCP 服务器提供。日志：`~/.openmausbot/logs/panel-tools/<工具>.<服务>.log`。

### 4.1 面板工具 → 助手 绑定矩阵

来源 `bots.json → panelTools`：

| 助手 | 部门 | 绑定面板工具 |
| --- | --- | --- |
| 剪辑小杰 | 运营部 | 数字人口播 |
| 新媒体小豆 | 运营部 | 自媒体采集、账号监控、抖音运营、私信中心 |
| 私域小赞 | 营销部 | 抖转微 |
| 线下小圈 | 营销部 | LBS 商机分析、商家线索、门店选址 |
| GEO小吉 | 营销部 | GEOFlow、GEO诊断 |
| 法务小章 | 支撑部 | 合同风险审查、项目中枢 |
| HC Bot | 未分组 | 项目中枢 |

13 个面板工具全部有归属，没有闲置项。

### 4.2 面板工具背后的 MCP 工具（助手真正能调用的）

| MCP 服务器 | 工具 | 数量 |
| --- | --- | --- |
| `hctool-media-harvest` | `harvest_env`、`harvest_platforms`、`harvest_start`、`harvest_status`、`harvest_jobs`、`harvest_cancel`、`harvest_probe`、`harvest_ingest`、`harvest_analytics`、`harvest_export`、`harvest_guide`、`content_search`、`content_detail`、`comment_search` | 14 |
| `hctool-geo-auditor` / `geo-diagnosis` | `geo_audit`、`geo_compare`、`geo_list_audits`、`geo_get_audit`、`geo_score_passage`、`geo_citability_audit`、`geo_crawler_check`、`geo_generate_llms_txt`、`geo_generate_schema`、`geo_ai_visibility` | 10 |
| `hctool-poi-hunter` | `resolve_city`、`estimate_job`、`create_job`、`run_job`、`pause_job`、`resume_job`、`stop_job`、`list_jobs`、`get_progress`、`get_results`、`get_summary`、`export_leads`、`fill_missing_tel`、`get_brands`、`get_analytics`、`get_follow_ups`、`set_follow_up`、`list_templates`、`run_template`、`diff_jobs`、`delete_job`、`check_setup` | 22 |
| `hctool-lbs-miner` | `resolve_origin`、`poi_anchor_scan`、`scan_radius`、`nearby_leads`、`nearby_feed_scan`、`competitor_map`、`supply_demand`、`demand_heat`、`lead_list`、`lead_score`、`route_plan`、`reach_plan`、`reach_execute`、`compliance_gate`、`content_radar`、`fan_quality`、`peer_fans`、`fans_intersect`、`account_pool`、`account_profile`、`user_geo_infer`、`snapshot_diff`、`export_report` | 23 |
| `hctool-landingsite` | `access_profile`、`analyze_site`、`compare_sites`、`competition_profile`、`dataset_health`、`demand_proxy`、`export_report`、`format_lookup`、`poi_nearby`、`rent_threshold`、`scan_area`、`snapshot_manage`、`landingsite` | 13 |
| `hctool-comment-watch` | `watch_add`、`watch_list`、`import_comments`、`collect_run`、`job_status`、`classify_batch`、`score_intent`、`detect_risk`、`digest`、`competitor_report`、`draft_reply`、`alert_rule`、`export_events` | 13 |
| `hctool-douyin2wx` | `douyin2wx`、`scan_script`、`rewrite_script`、`build_playbook`、`gen_channel_codes`、`register_ext_link`、`check_ext_health`、`import_ext_stats`、`extract_leads`、`funnel_report`、`lexicon_lookup`、`audit_account`、`export_assets` | 13 |
| `hctool-contract-guard` | `analyze_contract`、`list_contract_rules`、`explain_rule`、`contract_rule_stats`、`export_contract_report` | 5 |
| `hctool-youtube-kol-finder` | `search_kols`、`get_search_results`、`save_kol`、`save_kols_batch`、`list_saved_kols`、`remove_saved_kol`、`export_saved_csv`、`search_history` | 8 |
| `hctool-digital-human-studio` | `create_video_job`、`get_job_status`、`get_job_result`、`cancel_job`、`list_jobs`、`retry_failed_segments`、`upload_asset`、`list_assets`、`get_settings`、`update_settings`、`get_cost_stats` | 11 |
| `project-hub` | `pm_whoami`、`pm_list_projects`、`pm_list_tasks`、`pm_get_task`、`pm_create_project`、`pm_create_task`、`pm_assign_task`、`pm_task_action`、`pm_comment`、`pm_report` | 10 |
| `hctool-jianying-ai-studio` | `jy_env_status`、`list_materials`、`create_draft`、`list_drafts`、`get_draft_info` | 5（当前不可用） |

> 抖音运营（`douyin-assistant`，29 个 `dy_*` 工具）与私信中心（`dm-hub`，15 个 `dm_*` 工具）代码里工具齐全，但**尚未在 `config.json → mcpServers` 注册**，助手目前只能看面板、不能调工具。详见第 10 节。

---

## 5. 已注册 MCP 服务器（12 个）

来源 `config.json → mcpServers`，健康状态 `mcp-health.json`：

| 名称 | 启动方式 | 状态 |
| --- | --- | --- |
| `android` | node + `server/drivers/phone-proxy.ts`（PATH 指向 platform-tools） | ✅ |
| `hctool-media-harvest` | Python venv + `media-harvest/mcp_server.py` | ✅ |
| `hctool-douyin2wx` | node + `HCTool/douyin2wx/mcp-server.js` | ✅ |
| `hctool-geo-auditor` | Python venv + `HCTool/geo-auditor/mcp_server.py` | ✅ |
| `hctool-digital-human-studio` | node + `HCTool/digital-human-studio/mcp-server.js` | ✅ |
| `hctool-jianying-ai-studio` | Python venv + `HCTool/jianying-ai-studio/mcp_server.py` | ❌ `The server stopped before the MCP handshake finished.` |
| `hctool-poi-hunter` | node + `HCTool/poi-hunter/mcp-server.js` | ✅ |
| `hctool-lbs-miner` | node + `HCTool/lbs-miner/mcp-server.js` | ✅ |
| `hctool-landingsite` | node + `HCTool/landingsite/mcp-server.js` | ✅ |
| `hctool-youtube-kol-finder` | node + `HCTool/youtube-kol-finder/mcp-server.js` | ✅ |
| `hctool-comment-watch` | Python venv + `HCTool/comment-watch/mcp_server.py` | ✅ |
| `hctool-contract-guard` | node + `HCTool/contract-guard/mcp-server.js` | ✅ |

---

## 6. 技能库（Skill）

`skills/` 下 8 个，通过 `skill_manage` / `skills_list` 给助手用：

| 技能 | 用途 |
| --- | --- |
| `data-dashboards` | 用 `show_html` 做仪表盘/落地页/工具页，可 `publish_page` 上公网、按版本回滚 |
| `openmausbot-docs` | 回答 OpenMausBot 自身怎么用/怎么改：设置、数据目录、审批级别、routine、引擎、技能、团队、记忆、自托管 |
| `phone-connection` | 手机连不上电脑时的诊断与修复（同 Wi-Fi / 中继 / 隧道） |
| `phone-harness` | 通过 USB 调试操作真机：点、输、滑、截图，必须走 `phone` 工具而非裸 adb |
| `phone-flow-author` | 把一次真实操作固化成 YAML 单元操作（微信/抖音/小红书/快手） |
| `publish-to-netlify` | 把站点/应用发布到公网（Cloud 计划内置托管或自己的 Netlify） |
| `social-posts` | 社媒贴文多平台外观预览（IG/LinkedIn/X/Threads/FB/TikTok/Reels/Shorts） |
| `create-verification-skill` | 为一个项目生成可复用的验收技能 |

另有 2 个仓库开发用技能：`.claude/skills/verify-omb`、`.claude/skills/windows-release`（不参与助手运行时）。

---

## 7. 能力域清单（业务视角）

| 能力域 | 主要入口 | 落地形式 |
| --- | --- | --- |
| 对话与 IM | `message_person`、`post_to_room`、`post_to_thread`、`send_voice_note` | 聊天、房间、语音条 |
| 多助手协作 | `coordinate_bots`、`start_thread`、`assignment_status`、`burst` | 派活、并行子任务、参谋（Chief）层级 |
| 任务与线程 | `list_threads`、`retry_thread`、`session_search`、`board_*` | 独立任务会话、任务看板 |
| 记忆 | `memory_update`、`memory_log` + 记忆库/日记 | 长期事实、话题整理、遗忘 |
| 自动化 | `trigger`、`check_back`、`wait_until`、routine 调度 | 定时/Webhook/事件触发、自检回访 |
| 页面与发布 | `show_html`、`publish_page`、`publish_app`、`check_app_hosting` | 聊天内卡片、公网页面、托管应用 |
| 数据与 BI | `data_*`（5）+ `extract`、`decide` | SQL 查询、图表、结构化抽取、判定 |
| 会议 | `join_meeting`、`post_meeting_notes` | 入会、会议纪要 |
| 图像 | `generate_image`、`edit_image` | 文生图、参考图编辑 |
| 语音 | `send_voice_note` + TTS（ElevenLabs / Fish / xAI / 系统语音 / Chatterbox） | 语音回复、朗读 |
| 邮件 | `EMAIL_*`（5） | 收发、搜索、线程回复 |
| 电话/真机 | `device` 23 个 `PHONE_*` + 物理手机、Android 容器 | 短信/WhatsApp/日历/联系人/场景 |
| 电脑 | `computer`（Cua）+ `select_computer`、`vm_exec`、`shared_computer` | 本机、云电脑、VPS、共享机 |
| 浏览器 | `browser` 22 个 | 登录态复用、抓取、自动化 |
| 外部系统 | 12 个 MCP + Composio | SaaS、地图、爬虫、生成服务 |
| 团队与组织 | `propose_team_setup`、`list_team_library`、团队库/备份 | 团队模板、知识库、组织库 |

---

## 8. 权限、限额与审计

| 项 | 值 | 出处 |
| --- | --- | --- |
| 审批级别 | Full access（默认，本机）/ Ask / Approve for me | `docs/approval-levels.md` |
| 读自己文件 | 任何级别都不问（SOUL.md、技能、记忆、会话目录） | 同上 |
| 工具组开关 | meetings / data / pages / images / email | `packages/phone-protocol/src/tool-groups.ts` |
| 单请求工具上限 | 128（OpenAI 兼容端点硬限），按服务器配额分摊 | `server/tool-count-limit.ts` |
| 工具清单体积 | 43–57 KB；工具桥开启后 14.5–15.4 KB | `docs/agents-tool-bridge.md` |
| 调用超时 | 普通 130 s（宿主 120 s）/ 云电脑 9 min / 设备 705 s | `server/harness-budget.ts` |
| 文件读写 | 读 10 MB、写 25 MB，列目录 500 项 | `server/host-file-tools.ts` |
| 邮件参数 | 900 000 字节，内联图 ≤4 张 / 256 KiB | `server/email/tools.ts` |
| 花费 | 用量账本 + 上限 + 告警（`usage-caps`、`spend-cap`） | `server/usage-caps.ts` |
| 审计 | 工具调用流水、决策日志、记忆日记、任务时间线 | `server/decision-log.ts`、`server/task-timeline.ts` |

---

## 9. 按角色的调用配方（本机 7 个助手）

| 助手 | 典型链路 |
| --- | --- |
| 剪辑小杰 | 文案 → `create_video_job`（数字人口播）→ `get_job_status` 轮询 → `get_job_result` 取片 → `show_html` 预览/交付 |
| 新媒体小豆 | `harvest_start` 采集 → `content_search`/`comment_search` 选题 → `classify_batch` + `score_intent` 判意向 → `draft_reply` 出话术 → `dy_live_events` 监听直播 |
| 私域小赞 | `scan_script` 合规体检 → `rewrite_script` 改写 → `gen_channel_codes` 出渠道码 → `extract_leads` 抽线索 → `funnel_report` 归因 |
| 线下小圈 | `resolve_origin` → `scan_radius`/`poi_anchor_scan` → `lead_score` → `route_plan` → `reach_plan` → `export_report` |
| GEO小吉 | `geo_audit` 七维打分 → `geo_ai_visibility` 实测可见性 → `geo_generate_llms_txt` + `geo_generate_schema` 出模板 → `harvest_start` 生产内容 → 多站点分发 |
| 法务小章 | `analyze_contract` 48 条规则 → `explain_rule` 解释 → `export_contract_report` 出报告；项目管理走 `pm_create_task` / `pm_task_action` |
| HC Bot | `pm_whoami` 定角色 → `pm_list_projects` / `pm_list_tasks` → `pm_task_action` 提交验收 → `pm_report` 汇总 |

---

## 10. 缺口与建议（按优先级）

1. **`hctool-jianying-ai-studio` 握手失败** — 进程在 MCP handshake 前退出。建议：单独跑 `python mcp_server.py` 看 stderr，确认依赖/环境变量（`PYTHONIOENCODING` 等），修好后在 设置 → MCP 里点重连。当前 5 个剪辑工具助手拿不到。
2. **抖音运营 / 私信中心只有面板、没有 MCP** — 两个工具的 29 + 15 个工具都在源码里，但 `config.json → mcpServers` 没有对应条目（`hctool-douyin-assistant`、`hctool-dm-hub`）。补注册后小豆才能把"看数据"变成"自动处理"。
3. **面板声明的 MCP 名与实际注册名不一致** — 面板清单写 `geo-diagnosis` / `project-hub` / `digital-human-studio`，实际注册为 `hctool-geo-auditor` / （无） / `hctool-digital-human-studio`。项目中枢的 10 个 `pm_*` 工具目前**未注册**，法务小章和 HC Bot 暂时调不到。建议按面板声明的名字补一条注册。
4. **GEOFlow 无 MCP** — 依赖 `127.0.0.1:18080` 常驻服务；服务没起时面板空白。建议加开机自启或健康检查卡片。
5. **13 个面板工具 `defaultEnabled` 都是 false** — 现在靠 `bots.json → panelTools` 逐个绑定生效；重装/迁移后需要重新绑定，建议导出为团队模板。
6. **`android` 服务器与 `device` 服务器功能重叠** — 前者是 adb 代理，后者是手机中继；建议在助手的工具选择里明确只留一条路径，避免模型乱选。

---

## 11. 复核方法

```powershell
# 面板工具注册表（13 个，含版本、能力、MCP、导入时间）
Get-Content "$env:USERPROFILE\.openmausbot\panel-tools.json" -Raw -Encoding UTF8 | ConvertFrom-Json

# 助手与其面板工具绑定
(Get-Content "$env:USERPROFILE\.openmausbot\bots.json" -Raw -Encoding UTF8 | ConvertFrom-Json) |
  Select-Object name, section, panelTools, modelSelection

# 已注册 MCP 服务器
(Get-Content "$env:USERPROFILE\.openmausbot\config.json" -Raw -Encoding UTF8 | ConvertFrom-Json).mcpServers

# 健康状态（找 ok=false）
Get-Content "$env:USERPROFILE\.openmausbot\mcp-health.json" -Raw -Encoding UTF8

# 自有工具清单与分组
Get-Content server\drivers\agents-tool-groups.ts
Get-Content server\drivers\agents-catalog.ts

# 各服务器工具名
node -e "1" # 或直接对服务器发 tools/list：
# {"jsonrpc":"2.0","id":1,"method":"tools/list"}
```

---

*本文档由代码与运行态配置交叉核对生成；工具名以各服务器 `tools/list` 实际返回为准，`hctool-*` 的工具数会随版本增加。*
