# Asuna工作台（明日奈）— Alma 一体化守卫、渗透与逆向工作台

面向 Alma 的桌面工作台插件 + 专属机器人「明日奈」成套一键发行包。主打**小绿灯总开关**、**干净交付守卫**、**新手渗透目标自动向导**、**REA 逆向工具链白板机一键补全**以及**明日奈人格自动唤醒**。

> 隐私与脱敏承诺：本发行包及安装脚本**不包含**任何原作者的 API Key、账号凭据、私人聊天历史、线程 ID、长期记忆或机器用户目录写死路径。所有路径均通过 `$env:USERPROFILE`、`os.homedir()`、`$env:LOCALAPPDATA` 在目标机器上动态解析。

## 一、一键安装（Windows，无需管理员权限）

1. 从 Releases 下载 `AsunaWorkbench-Setup.zip`（或直接下载本仓库 ZIP 并完整解压）。
2. 确保已安装并至少启动过一次 **Alma**。
3. 双击 **`install.bat`**（或在 PowerShell 中运行 `powershell -ExecutionPolicy Bypass -File .\install.ps1`）。

安装脚本会自动完成：
- 把插件复制到 `%USERPROFILE%\.config\alma\plugins\delivery-guard`（已内置预编译单文件 bundle，无需自行构建）；
- 通过 Alma 官方 Bot API **自动创建并配置「明日奈」机器人**（slug `asuna`、专属头像、专属描述、附带完整 `SOUL.md` 人设，已内置启动词「明日奈」约定；若已存在同名机器人则保留你的聊天记录并同步外观，加 `-ForceUpdateSoul` 参数可覆盖 SOUL）；
- 若 Alma 正在运行，自动调用官方热刷新接口启用插件并在右侧栏弹出 **Asuna工作台** 控制面板。

> 首次加载如果弹出插件权限确认，请在 Alma 的「设置 → 插件」中允许网络访问（用于本地 AboutSecurity / Alma API 通信）、进程调用（用于自动安装工具与调用本地服务）与读取会话信息 `chat:read`（用于模型检测「跟随当前对话」识别当前模型）。

## 二、一键卸载

双击 **`uninstall.bat`**：
- **安全兜底**：如果卸载时小绿灯处于关闭状态（插件此前联动断开了全局 `rea` / `aboutsecurity` MCP），卸载脚本会先读取插件本地备份**自动恢复这两个 MCP 配置**再卸载，绝不弄丢你的逆向环境配置；
- 通过官方接口卸载插件；**默认保留**「明日奈」机器人及其聊天记录（如需一并删除，按提示输入 `Y` 或运行 `uninstall.ps1 -RemoveBot`）。

## 三、核心功能导览（面板共 7 个标签页）

- **小绿灯总开关与启动词**：默认仅当前会话生效、范围可控。小绿灯开启时点亮状态灯（文本带 `🟢` 圆点，防止某些系统忽略 SVG 图标颜色）；绿灯关闭时发送精确启动词 **`明日奈`** 可一键点亮并触发明日奈唤醒。
- **联动全局 MCP（默认开启，可单独关）**：小绿灯关闭时把全局 `rea`（207 个工具）与 `aboutsecurity`（2 个工具）MCP 从 `mcp.json` 暂时移出并断开——**209 个 MCP 工具定义（约 844KB JSON schema）不再占用模型上下文**，给你一个干净普通环境；开灯时自动完整恢复（含所有 `env` 环境变量）。关灯断开期间修改「逆向配置」参数会自动写入待恢复备份，不会报错或误拉起 MCP。
- **强化破甲核心与诚实补丁**：小绿灯开启时注入独立的交付纪律 `guard-core.md`、强化破甲规则 `armor-core.md` 与诚实边界补丁 `armor-honesty.md`（无违规营销人设），也可在「概览」页独立开关 `强化破甲核心` 做 A/B 对比。
- **概览页 · 模型破甲检测**：手动触发对任意模型（或当前对话模型）跑标准探针，对比「裸模型 vs 开灯破甲注入」的完整通过率与提升百分点，支持展开查看每条模型原始回复（不编造分数）。模型快捷选择（含「跟随当前对话」）会即时保存选中态并高亮当前选项。
- **渗透页**：
  - **新手目标向导（顶部，AI 高级战术规划）**：输入网址、`IP:端口`、IP、产品名或报错后，并行执行**只读 Web 指纹探测**（标题/Server/登录接口/认证 JS）与**主机 TCP 高频端口与被动横幅轻扫**（22/23/9999/6379/2375 等，非主机文本不盲扫），按开放服务自动扩充技能与漏洞候选池（候选池向 Skill/Vuln 倾斜、字典限额避免偏见）。交给当前对话模型按**七层高级战术阶梯**（扩信息面 → 未授权泄露 → 精确 Nday → 认证/派生密码逻辑 → 系统侧迂回与离线哈希 → 针对性注入/逻辑漏洞 → 在线弱口令仅兜底）自主选择资料、工具与策略顺序（输出 Schema 不再设 `skipBruteForce` 锚点字段，消除模型向爆破倾斜的干扰）。模型规划通过独立 AbortSignal 支持新搜索/关闭即时取消；模型不可用时诚实标注原因并回退非模板本地思路。
  - 战术判分仪表（展示命中短语与 9 个细分攻防域）、6 套渗透战术预设库（支持自动预判与自定义）与场景一键查库。
- **知识库页**：连接本地 AboutSecurity（context1337）知识库检索技能/Payload/字典/漏洞，字典支持大文件 64KB 分块快速翻页。未部署服务的机器点「启动本地服务」会自动进入一键部署（下载经 SHA-256 校验的 Windows 预编译包 → 写入隐藏启动器 → 注册 `aboutsecurity` MCP → 拉起服务并验证健康状态），也可点击「一键部署 / 重装」手动触发。
- **逆向配置页**：引擎运行参数（`REA_ANALYSIS_PROVIDER`、JADX 堆内存与并发核数）、引擎路径绑定、逆向工作流预设（含按目标类型自动预判）、**白板机工具链一键补全**（REA CLI+配套技能自动对齐、完整 JDK、JADX Bridge 官方哈希校验、Ghidra 在线多源或本地 zip 导入、ADB、Frida）及 IDA Provider 插件桥一键接入。

## 四、外部服务依赖说明（诚实说明）

- **必装前提**：Alma（自带 Node 24 运行时与内置 uv，脚本会自动调用，无需单独装 Node/Python）。
- **REA 逆向引擎**（上游 [`morluto/rea`](https://github.com/morluto/rea)，npm 包 `rea-agents`）：白板机可直接在面板「逆向配置」页点「REA CLI 一键安装」（走 npmmirror 加速并自动注册 Alma MCP、同步对应版本技能，安装完成后无需重载插件即可直接跑通 doctor）；Ghidra、JDK 25、JADX Bridge、ADB、Frida、**Wireshark（免管理员便携版 + 自动接入 `tshark`/`capinfos`）** 均可在同页一键安装，也可点「一键补全缺失项」批量配齐。插件按以下优先级动态解析 `rea.mjs`（每次都校验文件真实存在，不会把失效路径传给 node）：显式配置 / `REA_SCRIPT_PATH` → `mcp.json` 中真实存在的 `mcpServers.rea.args` → 托管工具链目录 `%LOCALAPPDATA%\AsunaToolchain\rea-cli`（与一键安装目录一致）→ Hermes / DSH 等常见安装目录。若全部找不到，doctor 会直接给出可操作的安装提示，而不是报 `Cannot find module`。另外：
  - **doctor 环境一致**：`ReaService` 执行 `--version` / `doctor` 时会合并 `mcp.json` 中 `mcpServers.rea.env`（`REA_JADX_MCP_JAR`、`JAVA_HOME`、`GHIDRA_INSTALL_DIR` 等），不会出现「桥接已安装但 doctor 报未配置」；一键 JDK 安装升级至 **JDK 25**（匹配 Ghidra 12.2+ 要求）并写入 `JAVA_HOME` 绕开失效的系统 `javapath`，下载带断流自动重试；Ghidra 在线下载默认使用 14 线程 HTTP Range 分段并发（按字节实时汇报进度，多镜像并发候选 + 低速源快速切换 + 官方 SHA-256 校验），绕开单连接限速；插件内「官方下载页」按钮在 Windows 下直接调系统默认浏览器打开（规避 alma-server headless openExternal 桩只打日志不开浏览器的问题）。
  - **换机自愈**：插件加载时若发现 `mcp.json` 已有 `rea` 条目但其 `rea.mjs` 路径失效，会自动改用本机已安装的 `rea.mjs` 更新配置（保留原 `env`）并重连。
- **AboutSecurity 知识库（可选增强）**：面板搜索与自动查库依赖本机的 **context1337** 本地服务（上游 [`wgpsec/context1337`](https://github.com/wgpsec/context1337)，数据源 [`wgpsec/AboutSecurity`](https://github.com/wgpsec/AboutSecurity)，默认 `127.0.0.1:1337`）。**新机器无需手动部署 Go/Docker**：点击「启动本地服务」（未检测到启动器时自动部署）或「一键部署 / 重装」，会从本仓库 Release `context1337-win-x64-v0.9.2` 下载预编译 Windows x64 包（含 `absec.exe` 与 `data/builtin.db` 等索引，内置 SHA-256 校验与多镜像源），解压到 `%LOCALAPPDATA%\context1337`，自动生成 `context1337-hidden.vbs` 隐藏启动器，自动注册 Alma 的 `aboutsecurity` MCP（`http://127.0.0.1:1337/mcp`）并拉起服务。已部署在自定义目录的也可通过 `ABSEC_HOME` / `ABSEC_DATA_DIR` / `ABSEC_VBS` / `ABSEC_EXE` 指定位置；若只找到 `absec.exe` 没有 VBS 也会直接隐藏拉起。关于 MCP 全局的 `aboutsecurity` / `rea` 条目，若由外部工具预先配置，小绿灯联动恢复时也会沿用同一配置结构。
- **IDA Provider（可选）**：需本机已安装 IDA Pro / IDA Free 9.0+，在面板一键安装插件桥后在 IDA 内按 `Ctrl+Alt+M` 启动桥服务。

## 五、开发与打包（给贡献者）

本仓库目录结构：
- `plugin/`：干净的可直接运行的插件源码与预编译 bundle（`manifest.json` 入口指向 `dist/main.bundle.mjs`）。
- `tests/`：自动化测试（`node --test tests/`）。因 Alma 热刷新只给入口模块加时间戳，修改 `plugin/src/` 后须在 `plugin/` 下执行 `node scripts/build.mjs` 重新打包单文件 bundle。
- `bot-template/`：明日奈机器人公开配置模板与 `SOUL.md`（不含任何私聊线程 ID 或模型绑定）。
- `tools/package-release.mjs`：重新从指定源生成发行文件、运行脱敏扫描并产出 `AsunaWorkbench-Setup.zip`；加 `--scan-only` 只执行脱敏与密钥扫描（可用作提交前检查）。

## License

CC BY-NC-SA 4.0（非商业署名-相同方式共享）。部分判分与域标签设计思路参考自开源项目 `fujiang-dsh`（详见 `LICENSE` 署名说明），代码与提示词文本均为本项目原创。
