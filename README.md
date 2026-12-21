# Closure Assistant · 可露希尔

可露希尔是一款面向 AI 编程助手的 Windows 桌宠。你可以拖动她、点击互动，也可以让她跟随 Codex、WorkBuddy、DeepSeek Harness（DSH）和 Antigravity 的任务。右键菜单可启动客户端和加载深色主题，按下鼠标滚轮可查看已连接的官方账户额度及当前对话的 Token 用量。

[快速上手](#快速上手) · [连接你的工具](#连接你的工具) · [深色主题](#深色主题) · [排查启动问题](#排查启动问题) · [开发指南](#开发指南) · [更新日志](CHANGELOG.md)

## 快速上手

桌宠支持 Windows 10 和 11 的 64 位系统，需要 Microsoft Edge WebView2 Runtime。Windows 11 通常已自带，缺少时可从微软安装。[WebView2 下载](https://developer.microsoft.com/microsoft-edge/webview2/#download-section)

1. [下载 v1.2.0 Windows x64 完整 ZIP](https://github.com/OndoP3901/Closure-Assistant/releases/download/v1.2.0/Closure-Codex-v1.2.0-win-x64.zip) 并解压。可在[发行说明](https://github.com/OndoP3901/Closure-Assistant/releases/tag/v1.2.0)核对 SHA-256，也可以[从源码构建](#构建与测试桌宠)。
2. 双击解压目录或 Release 构建目录中的 `closure-companion-tauri.exe` 启动桌宠。默认的本地构建路径是 `tauri/target/release/closure-companion-tauri.exe`。
3. **左键点击**触发互动，**按住左键拖动**可以换位置，**右键**打开设置或退出。**按一下鼠标滚轮**可查看已连接账户的额度或余额，以及当前对话已上报的本轮和累计 Token 用量。

从旧版升级时，先在桌宠右键菜单选择「退出桌宠」，再用新 EXE 替换原文件。沿用原路径可以继续使用已有的开机自启设置。打开新版桌宠，勾选「启用主题」并点击 Codex 旁的「启动」，即可加载更新后的样式。

右键菜单可以调整角色大小、透明度、帧率、气泡和音量，也可以选择配音语言、试听台词和自定义语音队列。取消「在桌面和其他软件中显示」，可让桌宠只跟随前台的联动应用。开机自启默认关闭。开启前请把程序放到长期使用的目录，因为 Windows 会记住它的完整路径。

找不到角色时，在 Windows 系统托盘右键点击桌宠图标，选择「显示桌宠」，角色会出现在鼠标所在的屏幕。再次双击 EXE 也能唤回桌宠。托盘的另一项「退出」会关闭程序。

## 连接你的工具

1. 安装 **Node.js 22 或更新版本**，在新开的终端运行 `node --version` 确认版本，再启动桌宠。[Node.js 官方下载](https://nodejs.org/zh-cn/download)
2. 安装想联动的桌面客户端。要查看账户额度或余额，请在相应客户端登录。
3. 右键打开桌宠菜单，点击该客户端旁的「启动」。桌宠会开启该客户端的联动，并按菜单顶部的「启用主题」设置加载主题。

四款客户端的任务联动和主题加载均通过本机 Chrome DevTools Protocol（CDP）接入。关闭「启用主题」后，仍可从同一入口启动联动和查询额度。取消某款客户端的联动开关可暂停读取该客户端的任务与账户数据。

| 客户端 | 已适配的 Windows 桌面版 | 中键气泡中的账户数据 |
| --- | --- | --- |
| Codex | Microsoft Store 版，已验证 26.1209.2770.0 | 官方账户额度和 ChatGPT 积分 |
| WorkBuddy | 5.11.3 正式版、5.12.1 灰度版 | 官方账号积分，支持零积分、不限量和未登录状态 |
| DSH | `0.2.2-rc.5` | 官方钱包的充值和赠送余额 |
| Antigravity | 独立的 Google Antigravity App `2.36.0` | 当前模型所属额度池的剩余百分比，按实际周期展示，例如 5 小时或 7 天 |

多个客户端已连接时，中键气泡会同时显示各账户的数据，以及桌宠当前跟随的对话所上报的本轮和累计 Token 用量。桌宠会跟随最近有活动的对话，整轮任务失败时仍会给出反馈。

新版 Codex 停用原有额度查询接口时，桌宠会调用同一安装包自带的 Codex 命令行工具，在后台读取官方额度。无需单独安装 CLI。正常情况下约每分钟刷新一次，切换账户后重新查询。额度周期和积分以官方账户实际返回的数据为准。

DSH 气泡优先显示客户端记录的整段对话用量。客户端仅提供新增用量时，气泡会标为「本次联动已统计」。中途接入正在进行的轮次时，完整的本轮计数从下一轮开始显示。

### 自定义安装路径

- **Codex** 通过 Windows 包注册信息获取 Microsoft Store 版的实际安装目录。
- **WorkBuddy 和 DSH** 会通过 Windows 安装记录和正在运行的客户端查找程序。如果「启动」时出现文件选择框，选择安装目录里的 `WorkBuddy.exe` 或 `DeepSeek Harness.exe`，桌宠会记住该位置。
- **Antigravity** 默认使用 `%LOCALAPPDATA%\Programs\Antigravity\Antigravity.exe`。装在其他目录时，将用户环境变量 `CLOSURE_ANTIGRAVITY_EXE` 设为实际 EXE 的完整路径，再重启桌宠。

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
| [tauri/src/](tauri/src/) | Rust 宿主、Windows 窗口与鼠标穿透、设置与自启、音频、应用联动以及测试。 |
| [tauri/frontend/](tauri/frontend/) | WebView2 页面入口、Tauri 命令桥接和界面冒烟测试。 |
| [shared/companion/](shared/companion/) | 桌宠前端、Spine 模型与动画、Fusion Pixel 字体、配音，以及 Codex、WorkBuddy 和 Antigravity 的 CDP 观察脚本。 |
| [themes/](themes/) | 四款应用的主题及启动脚本、DSH 联动脚本和联动测试。 |
| `tauri/target/release/` | 默认的本地 Release 构建输出目录。 |
| `tauri/dist/` | 存放本地发行包。 |

### 技术结构

- **Rust 宿主**使用 Tauri 2、WebView2 和 Windows API 管理透明窗、鼠标穿透和进程。Rust 使用 Rodio 与 Lewton 播放配音。联动和自启设置写入 `%LOCALAPPDATA%\ClosureCompanionTauri\profile.json`，外观与位置使用同目录下的 WebView2 配置。[宿主入口](tauri/src/main.rs) · [设置读写](tauri/src/settings.rs)
- **桌宠前端**使用 HTML、CSS 和原生 JavaScript。Spine 动画优先用 WebGL，初始化不可用时切换到 Canvas 2D。Cargo 构建时，`build.rs` 把页面和素材组装进 `tauri/.generated/frontend/`，由 Tauri 嵌入 EXE。[构建脚本](tauri/build.rs) · [渲染入口](shared/companion/upstream/assets/src/main.js)
- **任务与账户数据**由 Rust 汇总，再通过 Tauri 命令交给前端。CDP 调试端口仅绑定本机回环地址，连接前会核验端口归属及目标页面。Codex、WorkBuddy 和 Antigravity 的快照由 Rust 通过 CDP 直接读取。DSH 的启动助手通过 CDP 读取数据，再经 `%LOCALAPPDATA%\ClosureCompanion\bridges\dsh-cdp` 下的本地快照传给 Rust。[联动状态](tauri/src/linked.rs) · [Codex 适配器](tauri/src/codex.rs) · [WorkBuddy 适配器](tauri/src/workbuddy.rs) · [DSH 启动助手](themes/dsh/desktop.cjs) · [Antigravity 适配器](tauri/src/antigravity.rs)
- **主题**由桌宠内置的 Node.js 启动器通过本机 Chrome DevTools Protocol（CDP）加载。WorkBuddy 和 DSH 启动时直接从内置源码组装脚本和 CSS，DSH 还会调用客户端原有的主题服务。[Codex 配色和样式](themes/codex/) · [WorkBuddy 主题源码](themes/workbuddy/src/) · [DSH 主题源码](themes/dsh/src/) · [Antigravity 主题源码](themes/antigravity/)

### 构建与测试桌宠

在 Windows 上准备 Rust MSVC 工具链、Visual Studio C++ Build Tools、Windows SDK 和 WebView2。在仓库根目录执行以下命令。两次冒烟测试使用临时配置，验证动画、鼠标穿透、菜单和设置保存。

```powershell
Set-Location tauri
cargo build --locked
cargo test --locked
.\target\debug\closure-companion-tauri.exe --smoke
.\target\debug\closure-companion-tauri.exe --smoke --canvas
cargo build --locked --release
```

构建完成后，从仓库根目录直接打开 `tauri/target/release/closure-companion-tauri.exe`。如果设置了 `CARGO_TARGET_DIR`，请打开该目标目录下 `release/` 中的 EXE。

### GitHub Release 发布规范

- Git 标签使用 `v主版本号.次版本号.修订号`，例如 `v1.2.0`。
- Release 标题统一为 `Closure Assistant <Git 标签>`。例如，标签为 `v1.2.0` 时，标题必须为 `Closure Assistant v1.2.0`。
- 新版本的完整包命名为 `Closure-Assistant-<Git 标签>-win-x64.zip`。v1.2.0 及更早版本保留原文件名，已有下载链接仍可使用。
- 附件只上传完整 ZIP，并在发布说明中写入该 ZIP 的 SHA-256。
- 发布前核对标题中的大小写和空格，确认版本号与 Git 标签、ZIP 文件名一致。

### 测试主题与联动

在仓库根目录用 Node.js 22 或更新版本运行测试。

```powershell
node --test 'themes/tests/*.test.cjs'
```

### 授权

完整 ZIP 根目录随附第三方声明，可离线查阅游戏素材版权、字体署名，以及桌宠、主题和第三方依赖的许可原文。[第三方许可与素材版权声明](THIRD-PARTY-NOTICES.md)
