# ClipVocab · YouTube 听力生词本

看 YouTube 学英语的浏览器插件：**字幕默认隐藏，听不懂再偷看**；点词查义、收藏例句，**自动截取这句原声**，跟读练习，一键同步 Anki。

**一份代码，Google Chrome 和 Microsoft Edge 通用，Windows 和 macOS 通用**，不需要分版本。

- 安装步骤（Chrome / Edge，Windows / Mac）：[docs/安装说明.md](docs/安装说明.md)
- 功能和快捷键：[docs/使用说明.md](docs/使用说明.md)

## 从源码安装（自己开发、调试时用）

1. 克隆仓库：

   ```bash
   git clone git@github.com:EvanZhangcn/ClipVocab.git
   ```

2. 打开扩展管理页并打开开发者模式：
   - Chrome：`chrome://extensions` → 右上角「开发者模式」
   - Edge：`edge://extensions` → 左下角「开发人员模式」
3. 点「加载已解压的扩展程序」（Edge 叫「加载解压缩的扩展」），选仓库里的 **`extension/`** 文件夹。
4. 改完代码后，在扩展页点 ClipVocab 卡片上的「重新加载」，再刷新 YouTube 页面。
   `git pull` 拿到新代码后也是一样。

## 打包给别人用

```bash
./scripts/package.sh
```

会生成 `dist/ClipVocab-v<版本号>.zip`。这一个 zip 发给用 Chrome 或 Edge、Windows 或 Mac 的人都行，解压出来的 `ClipVocab` 文件夹里带着安装说明和使用说明。发新版前先改 `extension/manifest.json` 里的 `version`。

## 目录结构

```
extension/              插件本体（加载 / 打包的就是这个文件夹）
  manifest.json         Manifest V3
  src/background.js     后台 service worker：查词、翻译、存储、Anki 同步
  src/main-world.js     注入页面主环境，接住 YouTube 播放器的字幕请求
  src/content/          视频页面里的字幕层、查词弹窗、录原声、快捷键
  src/lib/              存储、词典、AnkiConnect 客户端
  src/vocab/ vocab.html 生词本页面
docs/                   安装说明、使用说明（打包时会放进 zip）
scripts/package.sh      打包脚本
```

## 浏览器和系统兼容说明

- **Chrome / Edge**：两者都是 Chromium 内核，插件只用了标准的 `chrome.*` 扩展接口（Edge 原生支持这套接口），扩展页面的地址在两个浏览器里都是 `chrome-extension://`，所以同一个文件夹直接通用。最低版本 116（`manifest.json` 里的 `minimum_chrome_version`，Edge 的版本号和 Chromium 一致）。
- **Windows / Mac**：插件全是 JS / HTML / CSS，没有系统相关的代码。只有几处体验上的差异已经处理好了：
  - 字体按系统自动选（Mac 用苹方 / San Francisco，Windows 用微软雅黑 / Segoe UI）；
  - 生词本里保存笔记：Windows 按 Ctrl+Enter，Mac 按 ⌘+Enter；
  - 原声优先录成 m4a（AAC），浏览器不支持时自动改录 webm，同步到 Anki 时文件后缀会跟着变。
- **数据**：每个浏览器各存各的（`chrome.storage.local`），互不相通。换浏览器或换电脑用生词本里的「完整备份 / 导入备份」迁移。
- 以后如果要上架 Chrome 应用商店和 Edge 加载项商店，也可以用同一个 zip 分别提交。
