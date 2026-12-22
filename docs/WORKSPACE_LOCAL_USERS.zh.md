# Workspace 本地账号与统一账号管理运维

Chorus 支持租户本地用户名/密码凭据与 OIDC 单点登录并存。账号和凭据属于单一 Workspace；不同 Workspace 可使用相同用户名或邮箱。已有非 OIDC Workspace 和部署级开发 fallback `DEFAULT_USER` **不会自动转换**为受管本地账号体系。

当前权限模型是 **Superadmin 统一账号管理**。Workspace Admin 仍作为兼容性的 Workspace 标记存在，但不再授权任何账号管理变更操作。

## 权限边界与管理入口

1. 登录 Superadmin 控制台并打开目标公司。账号管理面板包含 **Users**、**Agents**、**API keys** 三个标签，以及相互独立的认证模式开关。
2. 创建本地 Workspace 时选择「创建公司 → 本地用户名和密码」，输入 Workspace 名称及首位管理员的用户名、邮箱，并在离开页面前复制邀请路径。只通过可信渠道发送给指定接收者。系统不会自动发送邮件，本流程不依赖 SMTP。
3. 接收者打开一次性链接，设置并确认密码，然后返回普通登录页；接受邀请不会自动登录。
4. 首位管理员激活之前，Superadmin 的 Workspace 详情页仍支持经确认后重新生成邀请、撤销邀请或原子换人。重邀使旧链接失效；撤销会删除待激活账号，初始化继续等待替代管理员；换人即使复用原用户名/邮箱，也创建新 UUID。初始化一旦激活，此入口改为只读；以后删除该账号也不会重新开启初始化恢复。
5. 初始化完成后，所有人员账号生命周期操作都由 Superadmin 在公司账号管理面板执行。 legacy 的「设置 → 工作区用户」页面是已弃用的信息占位页。其直接变更 API（`/api/workspace/users` 下的 `POST/PATCH/DELETE`）已在服务端退役，对所有 actor（包括 Workspace Admin）返回标准 forbidden 错误。legacy GET 列表仅为兼容保留，仍要求 Workspace Admin 权限。
6. 凭据接受、登录发现、本地登录和用户自助修改密码不是管理变更操作，仍对目标最终用户开放。

首版只有一个固定管理能力 **Workspace Admin**，不提供可配置 RBAC。普通用户保留现有项目/业务访问模型。Workspace Admin 不绕过私有项目或项目组边界，也不再授予账号管理变更权限。

## 认证模式与 mixed 账号

`Company.localAuthEnabled` 与 `Company.oidcEnabled` 是由 Superadmin 控制的两个独立开关。启用 OIDC 必须提供 issuer 和 client ID。关闭任一模式只会阻止对应认证路径，不会删除身份、凭据、会话版本状态或历史审计记录。

认证模式只有一个写入方：`updateCompanyAuthMode`（认证模式卡片 / `PATCH /api/admin/companies/:uuid/auth-mode`），审计记录为 `company_auth_mode_updated`。公司资料编辑只允许修改 Workspace 名称，并对任何认证字段（`localAuthEnabled`、`oidcEnabled`、`oidcIssuer`、`oidcClientId`、`emailDomains`）返回 `BAD_REQUEST` 并指向认证模式端点。因此被禁用的登录方式保持禁用，直到 Superadmin 在认证模式界面显式重新启用；普通资料编辑绝不改动认证状态。允许的邮箱域名在任何认证模式下都可在认证模式卡片中编辑。

| 公司状态 | 含义 |
|---|---|
| `localAuthEnabled=true`、`oidcEnabled=false` | 仅本地交互式认证 |
| `localAuthEnabled=false`、`oidcEnabled=true` | 仅 OIDC 交互式认证 |
| 两者均为 true | mixed Workspace：SSO 与 Chorus 本地凭据路径可以并存 |
| 两者均为 false | 未配置本地/OIDC 交互式认证 |

具备 mixed 能力的人员记录同时拥有可信 OIDC subject、`localCredentialEnabled=true` 以及租户绑定的本地标识。纯本地用户在必填的 `oidcSub` 列中保存合成的 `local_<uuid>`。预创建的 OIDC 用户先保存 `preprovision_<uuid>` 占位符，直到首次可信 IdP 登录链接真实 subject。

Superadmin 创建流程可以创建纯本地受邀账号，也可以预创建 OIDC-only 用户资料，并能识别和管理已有 mixed 记录；凭据操作由 `localCredentialEnabled` 而不是仅由 `authType` 决定。

**首个本地凭据签发（2026-12-22，Idea 整体评审第 1 轮）：** 在启用本地认证的公司中，Superadmin 可以通过 `POST …/accounts/users/:uuid/credentials`（`purpose:"first-credential"`）或 Users 标签中的 **签发首个本地凭据** 操作，把第一个 Chorus 本地凭据显式附加到符合条件的 OIDC 账号。条件：账号为 active 的 OIDC 账号且尚未持有 Chorus 凭据，subject 为可信或预创建（`preprovision_`）——绝不允许合成 `local_`/`default_` subject——并且签发时公司启用本地认证。签发会递增会话版本、设置 `localCredentialEnabled=true`、签发一次性邀请链接（返回时 purpose 归一化为 `invite`），并审计为 `admin_first_credential_issued`。账号保留其外部 OIDC subject——SSO 继续可用，IdP 密码绝不改动。凭据建立后，普通的邀请/重置/强制轮换操作即可使用。

普通登录始终先输入用户名或邮箱，即使部署启用了 `DEFAULT_USER`。匹配多个 Workspace/身份时先选择，单命中自动跳过选择；确定后才输入本地密码或进入所选 Workspace 的 SSO 跳转。发现接口只暴露适用的 Workspace 名称/UUID 和完成 OIDC 跳转所需的配置，不公开成员资料或管理员状态。SSO 身份和密码仍由 IdP 管理。修改账号需返回识别步骤，返回时清空已输入密码。

## 人员账号生命周期

在 Superadmin 的 **Users** 标签中：

- 可在启用本地认证的公司创建本地凭据用户。新用户初始为 `invited`；服务端返回受控的相对邀请路径，绝不保存明文密码。
- 可在启用 OIDC 的公司预创建 OIDC 用户。该操作只创建非敏感资料：没有 Chorus 密码、本地凭据或凭据链接。
- 同一公司内重复的存续邮箱在创建时即被拒绝并返回 `409 CONFLICT`：本地账号创建与 OIDC 预创建都会将请求邮箱与现有存续行的 `email` 和 `localEmail` 列比对。这防止产生会静默破坏 OIDC 基于邮箱的身份链接的重复存续行（评审探测中，本地行遮蔽预创建 OIDC 账号曾导致连续 `401` 登录失败）。OIDC 登录链接守卫仍保留作为纵深防御；创建时的冲突拒绝是主要保证。
- 本地及 mixed 凭据账号的标识可按公司内规范化唯一性规则编辑。OIDC-only 登录标识属于 IdP，Chorus 拒绝编辑；显示名称等安全资料字段仍可编辑。
- 停用/启用及账号编辑会递增会话版本并撤销过期凭据链接。重新启用尚未设置密码的本地邀请时，账号回到 `invited` 并签发新邀请链接，不会变成无密码活跃账号。重新启用已建立密码的账号允许重新登录，但不会恢复旧会话。直接激活 invited 本地账号会被拒绝。
- 移除采用 tombstone：UUID 保留用于历史任务/活动归属，秘密和规范化登录标识被清除，认证被拒绝，标识可由全新的、不继承历史的账号复用。重建账号使用新 UUID，不继承 Workspace Admin 状态、成员关系、Agent ownership、密钥、会话、链接或历史。
- 生命周期事务锁定公司行、重新读取目标当前状态，并保护最后一位有效 Workspace Admin。服务端保护才是授权依据，隐藏 UI 控件不是授权措施。

OIDC-only 用户除非已经持有 Chorus 本地凭据，否则不能接收 Chorus 重置链接或被强制轮换；Superadmin 可先通过上述首个凭据签发流程为其附加凭据，之后标准凭据操作即可使用。Chorus 永远不会重置或修改外部 IdP 中的密码。

## 密码、自助修改与强制轮换

密码使用 bcrypt（成本因子 12），至少 8 个 Unicode 字符，UTF-8 编码不超过 72 字节，不额外要求大写、数字或符号。密码与确认框提供独立的显示/隐藏控件和实时规则反馈。密码哈希不会出现在用户 DTO、日志、审计记录或复制界面中。

持有 Chorus 本地凭据的已登录用户可在设置的 security/password 卡片中自助修改密码。`POST /api/users/me/password` 要求可信 `Origin`，用 bcrypt 校验当前密码，验证新密码策略，清除强制轮换标记，递增 `sessionVersion`，并撤销旧会话及未完成凭据链接。`GET /api/users/me/security` 只暴露客户端所需的无秘密状态：认证模式、公司开关、本地凭据存在性、强制轮换状态、会话 scope 和 Workspace Admin 状态。

Superadmin 强制轮换时：

1. 服务端设置 `passwordChangeRequiredAt`，递增 `sessionVersion`，撤销未完成凭据链接，写入审计并发布 account-access 变更。
2. 既有普通会话立即无法再通过普通应用授权。
3. 用户仍可使用当前本地密码登录，但服务端只签发 15 分钟的 `password_change` scope 受限会话，而不是完整会话。
4. 普通 API 拒绝该受限会话。只有 security bootstrap 与修改密码端点接受它；专用 `/change-password` 页面不可关闭，也没有进入普通应用的旁路。
5. 成功完成时会验证当前密码、应用 bcrypt 策略、清除 `passwordChangeRequiredAt`、再次递增 `sessionVersion`、撤销旧链接、使受限会话失效，并要求用户使用新密码重新建立完整登录。

本迭代不提供自助注册或忘记密码邮件流程。

## 凭据链接处理

邀请与重置链接均在 24 小时后到期。链接包含随机不透明凭据；服务端只保存 SHA-256 哈希。重新签发会使旧链接失效。链接绑定账号、Workspace 和凭据版本；过期、已使用、已替换或版本不匹配的链接返回统一失败。重置签发及接受都会撤销既有本地会话。单纯重置密码不会永久销毁 Agent API Key，密钥仍受到 owner 当前资格及项目访问限制。

签发凭据只返回受控的 `/login/local/accept?token=…` 路径。所有邀请/重置复制界面使用 `window.location.origin` 生成完整链接，保留浏览器当前访问的域名/CNAME、协议及端口。签发不依赖 `APP_URL`，也不信任请求 Host/forwarded headers；前端校验路径和 token 后才附加当前 origin，不复制服务端提供的外部域名。只调用 API 的客户端需要自行将相对路径解析到指定的公开前端 origin。接受页面使用 no-referrer 元数据，并在加载后移除地址栏中的 token 查询参数。

不要将凭据链接放进公开工单、截图、日志或工作报告。Next 开发请求日志排除接受页面 URL；生产反向代理/访问日志也应省略或脱敏其 `token` 查询参数，前端 no-referrer 不会替基础设施日志脱敏。

## Agent 与 API-key 管理

在 Superadmin 的 **Agents** 与 **API keys** 标签中：

- 可在所选公司列出、创建、编辑和删除 Agent。元数据包括名称、persona/prompt 字段、角色 preset、自定义权限位以及 owner 指派。有效权限仍是 preset 展开结果与自定义权限的并集。
- owner 指派和改派只接受同一公司内活跃且未删除的用户。删除 Agent 复用既有 assignment-release 行为，未完成指派不会继续归属于已删除 Agent。
- API key 可签发、设置非敏感描述名称、设置过期时间、更新这些非秘密字段以及撤销。原始 `cho_` key 只在创建时返回一次。之后的 DTO 只暴露 prefix、过期、撤销、使用时间等元数据，绝不暴露原始 key 或存储哈希。
- 撤销立即生效。重复撤销、跨公司 Agent/key、非活跃 owner 和未知目标都会被拒绝。

所属 Agent/API Key 的中央认证路径在 REST 与 MCP 中检查 owner 是否存在、是否同租户且活跃。停用或移除 owner 后密钥不能继续访问；密钥不会获得人类 Workspace Admin 能力。普通活跃 owner 的 Agent 保留已有 preset/custom 业务权限，私有项目/组访问仍受到现有 owner 授权上限约束。无 owner Agent 不变。停用 owner 是基于状态的撤权，因此重新启用已建立密码的 owner 可以恢复仍有效密钥的认证资格，但旧用户会话仍无效。

## 撤权、历史归属与运行时安全

每次本地会话认证都会重新查询用户和 Workspace，检查活跃状态与会话版本，并使用服务端当前状态而不是信任过期 token 声明。本地会话要求公司启用 local auth、用户 active 且未删除、`localCredentialEnabled` 有效，并且 `sessionVersion` 匹配。OIDC 会话要求公司启用 OIDC 且用户具有可信的非合成 OIDC 身份。Workspace Admin 声明从当前数据库状态读取，并在受限 password-change 会话中被抑制。

已建立的事件/通知 SSE 连接采用事务提交后的 `account_access_changed` 广播与 30 秒单调时钟授权租约。普通投递只检查内存有效性、已知凭据到期时间和租约截止时间，不重复完整认证、不写 API Key `lastUsed`。相关用户/owner/Agent/key 变化触发权威状态轻查，而非无条件断开。连接先登记监听再初次校验，校验中暂停排队投递；失败或取消时清理监听和计时器。走索引的轻查通常在 25 秒启动，早于既有 30 秒心跳；租约从查询开始而非完成时计时。定时器延迟、查询挂起或 best-effort Redis 漏信不能使投递越过 30 秒截止时间。这里有意接受有界的跨实例撤权窗口，不宣称等同逐消息权威撤权；既有项目/组资源授权仍独立保留。

停用、移除、重置、编辑或管理员权限变更会使旧会话失效。新的人工指派候选仅包含 Workspace 内活跃且未删除的用户。服务端对新的 task/Feature 指派、项目/组新增成员及角色提权执行同样的资格检查，直接提交旧 UUID 也无法绕过。已有无效成员仍可降权或移除，但继续受原有自动/最后管理员保护；历史归属和原成员关系不会转移到重建账号。

审计只记录 actor、action、target 标识，不记录凭据。不要把原始密码、邀请/重置 token、API key、密码哈希或 key 哈希写入审计或日志。

## 发现接口与限流运维

发现、登录和接受链接使用有界进程内限流。没有可信客户端地址时，只按规范化发现标识、租户+登录标识或接受链接 token 的哈希限流；不会使用共用 unknown-address 桶阻塞无关用户。

只有应用**只能通过强制的可信代理链访问、无法绕过代理直连**时，才启用 `AUTH_TRUST_PROXY=true`，否则保持未设置。单个 ALB 的默认 XFF append 模式（或单个覆盖 XFF 的代理）使用默认 `AUTH_TRUST_PROXY_HOPS=1`，选取经过验证的**最右侧**地址，不信任客户端可伪造的前缀。如果还有其他可信追加代理，应按真实右侧链长度显式设置 hop 数（1–16 的整数）；错误数量可能选到伪造值或所有用户共用的代理地址。无效/缺失地址或 hop 配置退回仅按身份限流。支持规范化 IPv4/IPv6，包括 ALB 可选的客户端端口格式。ALB preserve 模式或不能可靠追加/覆盖 XFF 的代理链不能启用此信任模式。

CloudFront → ALB 的 append 链中，XFF `client, cloudfront` 需要 `AUTH_TRUST_PROXY_HOPS=2`，选取 `client`；伪造前缀必须位于它的左侧。`.env.example` 默认不启用信任。CDK 的纯 ALB 模式配置一跳信任，ECS 入站仅允许 ALB；CloudFront 模式配置两跳但保持信任关闭，因为私有 ALB listener 还接受 VPC 流量，运维必须先关闭绕过 CloudFront 的路径才能启用信任。格式错误的本地登录请求直接拒绝，不检查凭据、不使用共享 `invalid` 桶。

**生产及多实例部署必须配置共享上游限流**以应对身份轮换（包括 password spraying）、代理绕过和持续攻击。仅身份限流无法阻止单一客户端轮流尝试不同账号，bcrypt 成本不能替代边缘限流。每个通过请求格式校验的登录尝试都进行 bcrypt 比较，包括未知或不合资格账号，因此边缘限流必须先于应用凭据计算。部署初始基线可考虑每客户端 IP 每分钟最多 60 个凭据请求、突发 10 个，再按 CPU 容量和共享 NAT 流量调优；这是运维配置示例，不是已实现的共享限额。接受链接先在 Workspace 锁内检查 token 有效性与账号资格，再计算密码哈希；随机、过期、已使用或版本过时的 token 不触发 bcrypt。进程内计数不跨实例共享，重启后不持久。fallback 最多保留 10,000 个桶，容量满时按最近使用情况淘汰，而不是拒绝所有新的无关身份；持续高基数压力可能重置被淘汰的限额。这仅是 best-effort 防御，不能替代可信边缘的强制限流。

**定向锁出的取舍：**没有可信地址时，同一 Workspace+登录标识的所有请求共享登录桶。默认每分钟 10 次尝试可能被针对已知标识连续提交错误密码耗尽，从而暂时挡住该用户的正常登录；持续请求可在每个窗口重复造成拒绝。这不会停用或删除账号。必须在应用之前使用有可信客户端归属的共享边缘限流和滥用控制应对；一般的单 IP 限额本身不能保证挡住分布式定向请求。不要通过信任可伪造的 forwarding headers 或恢复全局 fallback 桶来绕过该取舍。

## 可重跑的隔离验收

仅使用一次性数据库和独立应用进程，不操作真实 `.env`、`.pglite`、生产数据库、正常端口 8637 或共享开发数据库端口。当前统一账号验收命令是：

```sh
bash scripts/verification/run-account-management-e2e.sh
```

该脚本在专用 loopback 端口（默认 5446）创建新的 PGlite 数据库，推送 Prisma schema，在另一个专用端口（默认 3989）启动生产服务器，运行 `scripts/verification/account-management-e2e.mjs`，并在退出时拆除一次性环境。覆盖范围包括 Superadmin 人员 CRUD、独立认证模式开关、跨租户重复标识、邀请/重置接受与重放/过期、自助修改密码、强制轮换与受限会话、legacy 变更锁死、tombstone/重建、跨公司拒绝、Agent/API-key 生命周期、撤销以及 owner 停用后的 key 拒绝。`SKIP_BUILD=1` 可复用已有生产构建；`DB_PORT` 和 `APP_PORT` 可覆盖默认值，但脚本拒绝共享端口。

浏览器证据使用：

```sh
ACCOUNT_MGMT_PLAYWRIGHT_MODULE=/path/to/playwright \
  bash scripts/verification/run-account-management-browser-check.sh
```

浏览器脚本使用另一套一次性 PGlite/应用组合（默认 5447/3990），执行真实 Superadmin 登录，覆盖中英文及明暗主题，默认把遮蔽后的截图写入 `/tmp/acm-browser-verification`，并断言证据流中不存在凭据 token/原始 key。可用 `ACCOUNT_MGMT_TEST_SCREENSHOT_DIR` 修改截图目录。

较旧的 `scripts/verify-local-users*.mjs` 记录的是统一账号管理之前的 workspace-local 行为。除非它已明确适配 legacy 变更接口退役后的契约，否则不要把它当作当前 Superadmin 统一账号管理验收脚本。自动化报告必须记录真实执行结果。加密的 `docs/design.pen` 只能通过 Pencil MCP 更新；工具不可用时必须明确披露，不能直接编辑文件。
