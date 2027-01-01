# Image Studio · 本地生图工作室

把「中文描述 → Danbooru 标签 → ComfyUI 出图」这条链路做成一个**脱离 QQ / 聊天机器人、带网页界面、解压即用**的本地工具。

- 中文描述自动翻译成 Danbooru 标签（本地 Qwen3-8B **Heretic 去审查版**，离线；翻译成人向标签不会被拒）
- **图片反推**（WD14 EVA02-large，CPU，不占显存）：上传图片 → 一行英文 Danbooru tag；可选「无服装模式」额外去掉服装 / 配饰类 tag，只留姿势、表情、场景、构图、道具；结果可一键填入正面提示词
- ComfyUI 出图，支持高清修复、**脸部修复（默认开）**、LoRA（可多个串联，角色 + 画风）、多底模（WAI / NoobAI / Anima）
- 右侧角色提示词面板：给 LoRA 绑定角色提示词 TXT，切 LoRA 自动显示
- 仓库内附带 1 个**测试 LoRA**（Kohana_1_nai-000026，作者自训练，96.8 MB）和它的**示例角色提示词**，开箱即可在右侧面板看到
- 右下角小助手：9 个功能帮助按钮
- 点击生成结果可放大预览
- 服务器端生成图**自动清理**，不会把磁盘塞满

> `tools/7zr.exe` 已内置，不需要再下 7-Zip。
>
> **下载慢或断线**：GitHub 在国内直连常常只有几十 KB/s，建议**开启代理**，或改用**手机流量热点**；
> 中断后重跑会**断点续传**（不要删 `.part` 文件）。
> 官方便携包自带的 `ComfyUI_windows_portable\` 根目录，或手动解压多一层，`setup.ps1` 都会自动识别并搬到标准位置。

> 本仓库**只包含代码**，不会分发任何模型权重或运行时。首次运行 `start.bat` 会调用 `setup.ps1`，
> 从官方 / HuggingFace 镜像下载 ComfyUI、llama.cpp、底模与翻译模型（约 18 GB）。
>
> **Anima 底模是可选项**：它由三个文件组成（扩散模型 3.89 GB + 文本编码器 1.11 GB + VAE 0.24 GB，合计约 5.2 GB），
> 首次安装默认不下。需要时运行 `powershell -ExecutionPolicy Bypass -File setup.ps1 -WithAnima`，
> 已经装好旧版包的用户直接双击 `tools\upgrade-anima.bat` 跟着体检提示走即可（不改你的 `server\config.json`）。

## 环境要求

| 项目 | 要求 |
|---|---|
| 系统 | Windows 10 / 11 x64 |
| 显卡 | NVIDIA，显存 ≥ 8 GB（< 10 GB 会自动进入低显存模式） |
| 磁盘 | 约 25 GB 可用空间 |
| 网络 | 首次运行需联网下载（支持重复运行续传，已下载的会跳过） |

## 快速开始

1. 在 [Releases](../../releases) 下载 `image-studio-lite.zip` 并解压
2. 双击 **`start.bat`**
   - 首次会自动运行 `setup.ps1`：下载 Node、llama.cpp、ComfyUI、两个底模、Qwen3-8B
     （想要 Anima 底模再加 `-WithAnima`，多下约 5.2 GB）
   - 下载完成后浏览器自动打开 `http://127.0.0.1:34567`
3. 需要停止时双击 **`stop.bat`**（会关后端、翻译实例、ComfyUI）

### 从旧版升级（不用重下模型）

新版 `image-studio-lite.zip` 里**只有代码 / 脚本 / 文档**（约 78 MB）。已经装过旧版的，不用重下 ComfyUI 和那 20 GB 模型：

1. 解压新 zip，把 `server\`、`web\`、`docs\`、`tools\` 和根目录的 `setup.ps1` / `sources.json` / `start.bat` / `stop.bat` 覆盖到旧目录
2. **保留**你自己的 `server\config.json`、`state\`（翻译缓存、角色提示词），以及 `ComfyUI\` / `models\` / `bin\` / `node\`
3. 想要**图片反推**（WD14，v1.1.0 新增）：在安装目录运行一次 `powershell -ExecutionPolicy Bypass -File setup.ps1` —— 已有的 node / llama / ComfyUI / 底模都会跳过，只补 WD14 模型（约 1.2 GB）并给包内 python 装 `onnxruntime`。旧 `config.json` 里没有 `reverse` 段也能用（后端有默认值）
4. 想要 Anima：双击 `tools\upgrade-anima.bat` 体检，缺文件就 `tools\upgrade-anima.bat -Download`
5. 双击 `start.bat` 重启，底模下拉里会多出「Anima Base v1.0」，翻译卡片下面会多出「图片反推标签（WD14）」卡片

详细步骤见 [`docs/首次使用指南.md`](docs/首次使用指南.md) 第七节。

### 手动分步下载

```powershell
powershell -ExecutionPolicy Bypass -File setup.ps1
```

下载源都在 `sources.json` 里，可自行替换（例如换成自己的网盘直链）。

## 目录结构

```
image-studio/
├─ start.bat / stop.bat      # 一键启动 / 停止
├─ setup.ps1                 # 首次运行下载脚本（-WithAnima 加装 Anima 底模）
├─ sources.json              # 下载源配置
├─ tools/                    # 7zr + upgrade-anima.bat（老包装 Anima 的体检/升级）
├─ server/                   # 后端（零 npm 依赖，Node 内置 http）
│  ├─ index.js               # 路由与业务
│  ├─ gal-image-core.js      # ComfyUI 客户端
│  ├─ comfy_nodes/           # 自建 ComfyUI 节点源码（启动时自动同步到 ComfyUI/custom_nodes）
│  ├─ tag-translate.js       # 中文→Danbooru
│  ├─ reverse-prompt.js      # 图片反推（WD14 清洗规则 + 子进程封装）
│  ├─ wd14_tag.py            # WD14 ONNX 打标脚本（包内 python 运行）
│  ├─ llm-service.js         # llama-server 生命周期
│  ├─ config.json            # 配置
│  └─ tag-dictionary/        # 中英词典
├─ web/                      # 单页前端（零构建）
├─ node/                     # setup 下载的便携 Node
├─ bin/                      # setup 下载的 llama-server
├─ ComfyUI/                  # setup 下载的 ComfyUI 便携版
├─ loras/                    # 随仓库附带的测试 LoRA
├─ models/llm/               # 翻译模型 gguf
├─ models/wd14/              # 反推模型（WD14 EVA02-large ONNX + selected_tags.csv）
└─ state/                    # 运行期：缓存、角色提示词、日志
```

## 配置

主要改 `server/config.json`：

| 键 | 说明 |
|---|---|
| `image.defaultWidth/Height` | 默认出图尺寸（1360×768） |
| `image.defaultModel` | 默认底模 key（`wai` / `noobai` / `anima`）。底模列表本身**不在 config 里**，见 `server/models.json` |
| `image.faceDetailer` | 脸部修复：`enabled` 默认开；`models.<key>.denoise/sharpenAmount` 分底模调参（WAI/NoobAI 0.30/0.6，Anima 0.20/0.6），其余公共参数见配置 |
| `image.outputCleanup` | 输出图清理：`afterDownload` / `maxAgeDays` / `maxFiles` |
| `image.translate.useCache` | 翻译缓存开关（排查时可关） |
| `image.llm.gpuLayers` | 翻译模型 GPU 层数（低显存自动降） |

## 常见问题

**Q：第一次启动很久？**
下载约 18 GB，取决于网速；中断后重新双击 `start.bat` 会跳过已完成的文件。

**Q：显存 8 GB 能用吗？**
能，但翻译会慢（30~60 秒/句），且翻译与生图不能同时驻留显存（程序自动互斥）。

**Q：能加自己的 LoRA 吗？**
可以，界面「LoRA 管理」直接上传 `.safetensors`，或放进 `ComfyUI/ComfyUI/models/loras`。

**Q：能加第三个底模吗？**
内置三个：WAI（通用）/ NoobAI（v-pred）/ Anima（2B 拆分布局）。要再加，把条目写进 `server/models.json`
（字段照抄现有的，分离式底模填 `unet`/`clip`/`vae` 而不是 `file`），前端下拉会自动出现——不用改代码。

**Q：Anima 出图要注意什么？**
它是拆分布局底模，只有 UNET + 文本编码器 + VAE 三个文件，走 `UNETLoader`/`CLIPLoader`/`VAELoader`；
它只吃 Anima 训练的 LoRA，SDXL/NAI 的 LoRA 挂上去不报错但画面会变脏；画师标签要带 `@` 前缀，
提示词权重得比 SDXL 高（1.2 在它身上约等于没加权）。它的 VAE 是 16 通道视频 VAE，多张出图会被折叠，
所以「多张 + 高清」后端会自动逐张细化（像素域，不走 latent），这属于正常现象，不是卡住。

**Q：出图慢 / 卡住？**
高清 1080p + LoRA 单张 65~80 秒属正常；按钮上有计时。报「任务丢失 / 执行失败」重试或降分辨率。

## 版权与许可

- 本仓库代码：MIT
- ComfyUI：GPL-3.0（由 setup 从官方发布页下载）
- llama.cpp：MIT
- Node.js：MIT / 二进制内含 OpenSSL 等许可
- WAI Illustrious / NoobAI / Qwen3-8B-Heretic / Anima：各自模型许可，**由 setup 从 HuggingFace 镜像获取，本仓库不再分发**
  （Anima 为**非商业许可**，商用请自行确认）
- 测试 LoRA（Kohana_1_nai-000026）：作者自训练并随本仓库提供；其它 LoRA 请自行确认作者许可

本仓库只提供下载脚本与代码，模型文件的许可与使用限制请遵守各自发布页。仅供个人学习与测试使用。

## 致谢

- [ComfyUI](https://github.com/comfyanonymous/ComfyUI)
- [llama.cpp](https://github.com/ggml-org/llama.cpp)
- [Qwen](https://huggingface.co/Qwen)
- WAI / NoobAI / [Anima](https://huggingface.co/circlestone-labs/Anima) 的模型作者
