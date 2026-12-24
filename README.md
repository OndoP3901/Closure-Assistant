<img src="tauri/icons/icon.png" alt="可露希尔" width="96" align="right">

# Closure Assistant · 可露希尔

**v1.4.0 · Windows x64**　[下载最新正式版](https://github.com/OndoP3901/Closure-Assistant/releases/latest) · [更新日志](CHANGELOG.md)

可露希尔是一款 Windows 桌宠。她能跟随 Codex、WorkBuddy、DeepSeek Harness（DSH）和 Antigravity 的任务，在需要回答或任务结束时提醒你。中键点击角色即可查看已连接客户端的会话标题、任务状态、剩余额度和 Token 用量。

[快速上手](#快速上手) · [全局快捷键](#全局快捷键) · [连接你的工具](#连接你的工具) · [Agent 监控](#agent-监控) · [检查更新](#检查更新) · [深色主题](#深色主题) · [排查启动问题](#排查启动问题) · [开发指南](#开发指南)

> Apple Silicon 用户可试用 [macOS 实验版](macos/README.md)，需从源码构建。以下快速上手步骤适用于 Windows。

## 快速上手

支持 64 位 Windows 10 和 Windows 11。启动桌宠需要 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/#download-section)。如需联动客户端，请再安装 [Node.js 22 或更新版本](https://nodejs.org/zh-cn/download)。

1. 打开[正式版下载页](https://github.com/OndoP3901/Closure-Assistant/releases/latest)，核对版本号并下载 Windows x64 完整 ZIP。v1.4.0 的文件名为 `Closure-Assistant-v1.4.0-win-x64.zip`。下载页仍显示旧版时，可[从源码构建](#构建与测试桌宠)。
2. 按发行说明核对 SHA-256，将 ZIP 解压到长期使用且可写的目录。保留同目录的 `THIRD-PARTY-NOTICES.md`，双击 `closure-companion-tauri.exe` 启动。
3. **左键单击**角色互动，**按住左键拖动**调整位置，**中键单击**开关「Agent 监控」，**右键单击**打开「桌宠设置」。

从 v1.3.0 升级时，可在「桌宠设置」中点击「检查更新」，找到 v1.4.0 后选择「更新并重启」。从 v1.2.0 或更早版本升级时，请先右键选择「退出桌宠」，再把新版 ZIP 中的两个文件解压到原目录并替换旧文件。保持 EXE 路径不变即可沿用开机自启设置。

在「桌宠设置」中可调整角色大小、透明度、帧率、气泡和音量，选择配音语言、试听台词或自定义语音队列。取消勾选「在桌面和其他软件中显示」后，桌宠只跟随前台的联动应用。开机自启默认关闭。

找不到桌宠时，右键点击系统托盘里的可露希尔图标，选择「显示桌宠」，她会出现在鼠标所在的屏幕。再次双击 EXE 也能唤回桌宠。

## 全局快捷键

| 默认组合 | 功能 |
| --- | --- |
| `Ctrl + Alt + Shift + A` | 隐藏桌宠，再按一次原位显示。隐藏期间继续跟随任务。 |
| `Ctrl + Alt + Shift + S` | 暂停配音和音效，再按一次解除静音，保留各自开关和音量。 |
| `Ctrl + Alt + Shift + Z` | 打开或收起「Agent 监控」。桌宠隐藏或关闭气泡时也能使用。 |
| `Ctrl + Alt + Shift + X` | 打开或关闭设置面板。 |

右键桌宠，展开「快捷键设置」，点击要修改的组合并按下新组合，最后点击「保存快捷键」。按 Esc 可取消录入。「清除」可单独解除绑定，也可以关闭全部快捷键或恢复默认。右键菜单提供「Agent 监控」和静音按钮。桌宠隐藏后可从系统托盘选择「显示桌宠」。

可用 Ctrl、Alt 或 Win 搭配字母、数字或 F1 至 F24（F12 除外），也可添加 Shift。设置保存在 `%LOCALAPPDATA%\ClosureCompanionTauri\shortcuts.json`。若组合重复、Windows 拒绝注册或保存失败，原快捷键仍有效。启动时被占用的组合会在「快捷键设置」中提示，其余组合仍可使用。

## 连接你的工具

1. 安装 **Node.js 22 或更新版本**，在新开的终端运行 `node --version` 确认版本，再启动桌宠。[Node.js 官方下载](https://nodejs.org/zh-cn/download)
2. 安装想联动的桌面客户端。要查看账户额度或余额，请在相应客户端登录。
3. 右键打开桌宠菜单，点击该客户端旁的「启动」。桌宠会开启该客户端的联动，并按菜单顶部的「启用主题」设置加载主题。

四款客户端的任务联动和主题加载均通过本机 Chrome DevTools Protocol（CDP）接入。关闭「启用主题」后，仍可从同一入口启动联动和查询额度。取消某款客户端的联动开关可暂停读取该客户端的任务与账户数据。

### 自定义安装路径

- **Codex** 通过 Windows 包注册信息获取 Microsoft Store 版的实际安装目录。
- **WorkBuddy 和 DSH** 会通过 Windows 安装记录和正在运行的客户端查找程序。如果「启动」时出现文件选择框，选择安装目录里的 `WorkBuddy.exe` 或 `DeepSeek Harness.exe`，桌宠会记住该位置。
- **Antigravity** 默认使用 `%LOCALAPPDATA%\Programs\Antigravity\Antigravity.exe`。装在其他目录时，将用户环境变量 `CLOSURE_ANTIGRAVITY_EXE` 设为实际 EXE 的完整路径，再重启桌宠。

## Agent 监控

中键点击桌宠、按 `Ctrl + Alt + Shift + Z`，或在「桌宠设置」中点击「Agent 监控」。关闭气泡后仍可打开面板。再次按中键、使用同一快捷键或点击「收起面板」即可关闭。

面板只显示**已开启联动且已连接**的客户端。断线后自动隐藏，重连后自动恢复。找不到客户端时，可在「桌宠设置」中查看连接状态或点击「启动」。

- **查看会话**　点击客户端名称展开或折叠任务列表。每一行显示会话标题、状态和 Token 用量。标题暂不可用时，显示会话编号末尾几位。
- **筛选任务**　点击顶部的「等待回答」「进行中」或「已完成」筛选，再点一次取消。「全部任务」菜单还可筛选失败、中断或空闲的任务。
- **处理提问**　等待回答的会话高亮置顶，折叠列表后仍有提示。请在对应客户端中回复。
- **查看用量**　鼠标悬停在 Token 数字上可查看明细，面板底部显示今日用量。客户端没有提供用量时显示「未上报」。
- **查看额度**　右上角可切换「重置时间」和「倒计时」。剩余额度降至 10% 及以下时，圆环变红。

| 客户端 | 已适配的 Windows 桌面版 | 账户数据 |
| --- | --- | --- |
| Codex | Microsoft Store 版 `26.1209.2770.0`、`26.1218.6710.0` | 各额度周期的剩余百分比、重置时间和 ChatGPT 积分 |
| WorkBuddy | `5.11.3`、`5.12.1`、`5.13.2` | 官方账号积分，支持零积分、不限量和未登录状态 |
| DSH | `0.2.2-rc.5`、`0.4.0-alpha.1` | 官方钱包的充值和赠送余额 |
| Antigravity | 独立桌面版 `2.42.0`、`2.43.1` | 当前选中模型的剩余百分比和重置时间 |

Codex 原有额度接口不可用时，桌宠会调用同一安装包自带的命令行工具，无需另装 CLI。额度通常每分钟刷新一次，切换账户后会重新查询。Antigravity 直接读取当前模型，切换模型后约 3 秒刷新。

## 检查更新

从 v1.3.0 起，桌宠默认按电脑本地日期每天检查一次 [GitHub 最新正式版](https://github.com/OndoP3901/Closure-Assistant/releases/latest)。当天尚未检查时，启动约 10 秒后检查，连续运行跨日时也会检查。手动检查和离线尝试都计入当天次数，同一天重启不会重复自动检查。取消勾选「自动检查更新」后仍可手动点击「检查更新」。

1. 右键打开「桌宠设置」，查看当前版本。发现新版时，展开「发现新版」查看版本号、包大小和更新说明。
2. 点击「更新并重启」后才会下载完整 ZIP。桌宠会核对大小和 GitHub 附件的 SHA-256，仅提取根目录的 EXE 和许可文件。个人设置、快捷键和联动客户端保持不变。
3. 旧文件保存在安装目录的 `Closure-backup-进程号` 文件夹中。替换失败、新版无法启动或启动后 35 秒内异常退出时，桌宠会尝试回退。若需手动恢复，请先退出桌宠，再把备份的两个文件复制回安装目录。

更新检查仅请求公开发行信息，不发送对话、账户或用量数据。桌宠会跳过预发布版和低于或等于当前版本的发行包。文件哈希和程序包均来自 GitHub，当前版本没有独立的发行签名。

## 深色主题

菜单里的「启用主题」默认开启，并会记住选择。勾选后点击对应客户端旁的「启动」即可应用主题。要恢复原外观，取消勾选后再点「启动」。主题使用深色配色、紫蓝网格顶栏、洋红强调色和 Cascadia Mono 字体栈。Codex 输入文字、占位提示和正文的中文优先使用等线。仅权限和思考强度标签的中文优先使用本机的思源黑体 Medium 或 Noto Sans SC Medium，缺少时回退到主题字体。

Codex 的发送、停止按钮和思考强度条使用洋红色。空白输入框中的发送按钮保持半透明。Windows 高对比度模式下会关闭网格和扫描线。

## 排查启动问题

- 如果菜单提示普通客户端仍在运行，先保存工作并完整退出客户端，再从桌宠菜单启动。WorkBuddy 和 DSH 关闭窗口后可能仍在系统托盘运行，请从托盘退出。Codex 首次接入时会识别原有配置，并可能重启一次。
- 如果菜单提示找不到 Node.js，确认新终端中的 `node --version` 为 22 或更高，然后重启桌宠。
- 菜单会显示启动失败原因。Codex 的最近一次启动错误保存在 `%LOCALAPPDATA%\ClosureCodexTheme\last-error.txt`。WorkBuddy 和 Antigravity 的主题助手日志分别在 `%LOCALAPPDATA%\ClosureWorkBuddyTheme\helper.log` 和 `%LOCALAPPDATA%\ClosureAntigravityTheme\helper.log`。

## 开发指南

### 目录结构

| 目录 | 职责 |
| --- | --- |
| [tauri/src/](tauri/src/) | Rust 宿主、Windows 窗口与鼠标穿透、设置与自启、全局快捷键、版本更新、音频、应用联动及测试。 |
| [tauri/icons/](tauri/icons/) | 可露希尔 Q 版图标原图和多尺寸 ICO。Windows 程序与托盘共用该图标。 |
| [tauri/frontend/](tauri/frontend/) | WebView2 页面入口、Tauri 命令桥接和界面冒烟测试。 |
| [shared/companion/](shared/companion/) | 桌宠前端、Spine 模型与动画、Fusion Pixel 字体、配音，以及 Codex、WorkBuddy 和 Antigravity 的 CDP 观察脚本。 |
| [themes/](themes/) | 四款应用的主题及启动脚本、DSH 联动脚本和联动测试。 |
| [scripts/](scripts/) | Windows 发行包检查脚本。 |
| `tauri/target/release/` | 默认的本地 Release 构建输出目录。 |
| `tauri/local-runtime/` | 可选的本机运行目录，独立于 Cargo 构建缓存。 |
| `tauri/dist/` | 存放本地发行包。 |
| `archive/` | 本地历史构建、日志与预览图，不提交到 Git。 |

### 技术结构

- **Rust 宿主**使用 Tauri 2、WebView2 和 Windows API 管理透明窗、鼠标穿透和进程。Rust 使用 Rodio 与 Lewton 播放配音。联动和自启设置写入 `%LOCALAPPDATA%\ClosureCompanionTauri\profile.json`，外观与位置使用同目录下的 WebView2 配置。[宿主入口](tauri/src/main.rs) · [设置读写](tauri/src/settings.rs)
- **桌宠前端**使用 HTML、CSS 和原生 JavaScript。Spine 动画优先用 WebGL，初始化不可用时切换到 Canvas 2D。Cargo 构建时，`build.rs` 把页面和素材组装进 `tauri/.generated/frontend/`，由 Tauri 嵌入 EXE。[构建脚本](tauri/build.rs) · [渲染入口](shared/companion/upstream/assets/src/main.js)
- **任务与账户数据**由 Rust 汇总，再通过 Tauri 命令交给前端。CDP 调试端口仅绑定本机回环地址，连接前会核验端口归属及目标页面。Codex、WorkBuddy 和 Antigravity 的快照由 Rust 通过 CDP 直接读取。DSH 的启动助手通过 CDP 读取数据，再经 `%LOCALAPPDATA%\ClosureCompanion\bridges\dsh-cdp` 下的本地快照传给 Rust。[联动状态](tauri/src/linked.rs) · [Codex 适配器](tauri/src/codex.rs) · [WorkBuddy 适配器](tauri/src/workbuddy.rs) · [DSH 启动助手](themes/dsh/desktop.cjs) · [Antigravity 适配器](tauri/src/antigravity.rs)
- **主题**由桌宠内置的 Node.js 启动器通过本机 Chrome DevTools Protocol（CDP）加载。WorkBuddy 和 DSH 启动时直接从内置源码组装脚本和 CSS，DSH 还会调用客户端原有的主题服务。[Codex 配色和样式](themes/codex/) · [WorkBuddy 主题源码](themes/workbuddy/src/) · [DSH 主题源码](themes/dsh/src/) · [Antigravity 主题源码](themes/antigravity/)

Codex 的实时事件缺少标题时，桌宠按完整会话 ID 查询对应 `CODEX_HOME` 中的 `session_index.jsonl`，最多读取末尾 8 MiB。DSH 的会话标题随联动快照写入本机的 `dsh.json`。

### 构建与测试桌宠

在 Windows 上准备 Rust MSVC 工具链、Visual Studio C++ Build Tools、Windows SDK 和 WebView2。在仓库根目录执行以下命令。两次冒烟测试使用临时配置，验证动画、鼠标穿透、菜单、设置保存和四款客户端的任务显示。

```powershell
Set-Location tauri
cargo build --locked
cargo test --locked
.\target\debug\closure-companion-tauri.exe --smoke
.\target\debug\closure-companion-tauri.exe --smoke --canvas
cargo build --locked --release
```

构建完成后，从仓库根目录直接打开 `tauri/target/release/closure-companion-tauri.exe`。如果设置了 `CARGO_TARGET_DIR`，请打开该目标目录下 `release/` 中的 EXE。

长期运行或开机自启时，建议退出桌宠后，将新构建的 EXE 和仓库根目录的 `THIRD-PARTY-NOTICES.md` 一起复制到 `tauri/local-runtime/`，再从该目录启动。这样清理构建缓存不会移除正在使用的程序。后续从源码更新时也要替换运行目录里的文件。

### GitHub Release 发布规范

| 项目 | v1.4.0 |
| --- | --- |
| Git 标签 | `v1.4.0` |
| Release 标题 | `Closure Assistant v1.4.0` |
| Windows x64 完整包 | `Closure-Assistant-v1.4.0-win-x64.zip` |

1. 核对 `tauri/Cargo.toml`、`tauri/Cargo.lock` 和 `tauri/tauri.conf.json` 的版本号，更新 README、更新日志和第三方声明。
2. 将 Release 构建的 `closure-companion-tauri.exe` 与仓库根目录的 `THIRD-PARTY-NOTICES.md` 放在 ZIP 根目录，保存到 `tauri/dist/`。完整包不超过 128 MiB，使用存储或 Deflate 压缩。
3. 为通过测试的提交创建本地版本标签，在仓库根目录运行检查脚本。脚本默认使用当前版本号。

```powershell
powershell.exe -NoProfile -File .\scripts\Test-Release.ps1
```

发布时只上传完整 ZIP，在发行说明中附上脚本输出的 SHA-256，并将正式版标记为 Latest。自动更新依赖 GitHub 附件的 `digest` 字段，格式为 `sha256:` 加 64 位十六进制摘要。

### 测试主题与联动

在仓库根目录用 Node.js 22 或更新版本运行测试。

```powershell
node --test 'themes/tests/*.test.cjs'
```

## 授权

完整 ZIP 根目录随附第三方声明，可离线查阅游戏素材版权、字体署名，以及桌宠、主题和第三方依赖的许可原文。[第三方许可与素材版权声明](THIRD-PARTY-NOTICES.md)
