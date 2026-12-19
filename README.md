# RestaurantMenu

把一份 PDF 放入对应目录，构建后即可通过固定链接阅读。网页按原稿顺序铺满宽度，保留双指缩放，不显示阅读器工具栏。不需要服务器或管理后台。

## 上传和更新菜单

| 选择 | GitHub 仓库里的路径 | 顾客打开的地址 |
| --- | --- | --- |
| A 极速：日常菜单首选，网页不加载 JS 或原 PDF | `menus/fast/madrid/menu.pdf` | `/madrid` |
| B 交互：需文字选择、查找或可点击链接 | `menus/interactive/hotel-sol/menu.pdf` | `/hotel-sol` |

1. 本地建一个短名称文件夹，例如 `madrid`，放入唯一的文件 `menu.pdf`。在 GitHub 对应的 `menus/fast/` 或 `menus/interactive/` 里，用 **Add file → Upload files** 拖入文件夹，检查路径后提交。网页上传单文件上限为 25 MiB。
2. 名称只能用小写英文字母、数字和单个连字符，不能以连字符开头或结尾。全站不能重名，也不能叫 `index`、`404`、`assets`、`fast` 或 `interactive`。
3. 替换同路径 PDF 即可改价。切换模式时，在同一次提交中移动文件夹，保持名称不变。删除目录后，该链接在下次成功部署后返回 404。
4. 使用正式域名加名称制作二维码，如 `https://menu.example.com/madrid`，不带 `.pdf`、`.html` 或模式名。根路径不是餐厅列表；空站和未知地址显示西语 404。

**仅上传可公开的菜单。** 建议使用私有仓库。A 不发布原 PDF。B 即使是纯图片菜单也会发布完整 PDF 数据（包括元数据）；分块不是访问控制。网站不做 OCR 或自动排版。无文字层的扫描件不能搜索，图片替代说明也不能代替完整的文字菜单。

## 构建和测试

使用 `.node-version` 指定的 Node.js 24.24.0（Windows 使用 nvm 时可执行 `nvm use 24.24.0`）。在项目根目录运行：

```sh
npm ci
npm test
npm run build
```

`dist/` 仅用于构建产物，每次重新生成，不要手动往里面存文件。请从可信的固定版本构建，不要在构建期间同时改动 `menus/`。构建日志按 PDF 原始页数统计，不把图片切片算作页。

### 超长页与大文件

- 每页只生成一套 WebP（质量 96，有损）。未旋转且由单张 RGB 图片完整覆盖的页面直接提取像素，保留原始分辨率；其他页面（如矢量、图文混排、含留白或旋转）按 2160 px 宽渲染。超过 3840 px 高时自动纵向切片，超长首页首片高 1536 px，其余每片最多 3840 px。首图优先，浏览器可预取附近图片。无损 WebP 不是当前方案；如验证后仍不够清晰，再单独切换到方案二。
- B 首图解码完成、失败或等待 1.2 秒后启动 PDF.js。只绘制视口附近的切片，离屏后保留已绘制的画布，回滚无需重画。尺寸变化时新画布就绪才替换旧画布。文字和链接按 PDF 原页定位；为支持全文查找，首绘后会分批读取其他页的文字。
- 原件不超过 4 MiB 时直接发布 `.pdf`。PDF.js 会在服务器正确支持 `206` 时尝试用 HTTP Range，否则可能下载整份文件。超过 4 MiB 时，构建器无损拆成 1 MiB 的 `.bin` 文件（末块可更小），PDF.js 按需读取；这些请求是普通静态 GET，不依赖 `206`。分块读取失败时继续显示 WebP。文档结构、共享资源和全文查找仍可能需要大部分甚至全部块。
- `interactive` 始终加载原 PDF，纯图片也不切换到 `fast`。PDF.js 按显示尺寸、设备像素比和缩放倍率绘制，画布不低于预览宽度；若超出单片画布预算或绘制失败，该片保留 WebP。单页大图可能需要下载全部分块才能绘制，不会凭空增加原图细节。

浏览器测试用临时生成的菜单和本地服务器，不改动 `menus/`。可用 `npx playwright install chromium` 后运行 `npm run test:browser`，也可指定已安装的 Chrome：

```powershell
$env:PLAYWRIGHT_CHANNEL = 'chrome'
npm run test:browser
```

## GitHub Actions 与 Cloudflare Pages

`.github/workflows/ci.yml` 在推送 `main` 或 `feat/static-menu`、向 `main` 提交 Pull Request 及手动触发时执行 `npm ci`、Node 测试、Chromium 浏览器测试和完整 `npm run build`。它只进行检查，不直接发布，也不需要 Cloudflare Token。任何菜单文件无效、重名或超出发布限制都会令 CI 失败。

本地构建不会上传文件。确认可发布后，在 Cloudflare Pages 连接 GitHub 仓库，选择无框架、生产分支 `main`、仓库根目录、构建命令 `npm run build`、输出目录 `dist`，使用支持 `.node-version` 的构建环境。部署成功后用 Pages 分配的域名或独立子域名访问。建议先预览，再印刷二维码。

GitHub Actions 和 Pages 独立构建，Pages 不会自动等待 Actions 的测试结果。若要测试通过后才能发布，请为 `main` 设置分支规则，要求通过 Pull Request 合并且 `build` 检查成功。只想发布正式站时，在 Pages 关闭其他分支的预览部署。

- 不要给 HTML 设置长期强缓存；`_headers` 仅长期缓存带指纹的 `/assets/*`。修改后重新打开原链接即可获取新版本。
- 免费计划按单文件 25 MiB、整站 20,000 个文件、单次构建 20 分钟、每月 500 次构建规划，以上线时的 [Pages 限制](https://developers.cloudflare.com/pages/platform/limits/) 为准。B 的每个静态分块都计入站点文件额度。分块只影响发布产物；源文件仍受 GitHub 限制，网页上传超过 25 MiB 时可改用普通 Git（单文件上限 100 MiB）。
- 上线前在手机检查价格、重音字符、翻页、放大及弱网情况。构建失败时先查看日志中的菜单和页码；已发布的错误版本可在 Pages 的 **Deployments** 选上一次成功的生产部署回滚，再修复源文件。
