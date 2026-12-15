# 开发与发布

本文件面向仓库维护者。用户文档见 [README.md](README.md)。

## 开发

```bash
npm install
npx tsdown          # lib/index.js（host, esm）+ lib/client.js（浏览器 bundle）
npx tsc --noEmit    # 类型检查
npm test            # node:test：文本清洗/切块/截断、WAV 解码、状态文案、配置解析
```

`.github/workflows/ci.yml` 在 push 与 PR 时跑 typecheck、测试、构建与 `npm pack --dry-run`（核对 files 白名单）。

客户端按职责拆在 `src/client/`：`companion.ts`（事件流与钩子）、`widgets.tsx`（图标与状态胶囊/控制轨/气泡）、`style.ts`（注入样式）、`avatar.tsx`（舞台与状态编排），媒体与 RTC 各自独立文件。

`lib/client.js` 必须保持 `window.__ModuleLoader__.load({ id, factory })` 外壳，由 `tsdown.config.ts` 注入。

## 发布

npm 与 GitHub 同时发，两者互不替代：npm 是用户默认的安装路径，GitHub 是条目身份与归档。

```bash
npm version patch --no-git-tag-version   # 版本只递增，已发布的版本不可覆盖
npx tsc --noEmit && npm test && npx tsdown
npm pack --dry-run                       # 核对 files 白名单与实际体积
npm publish                              # 需要 2FA
git commit -am "chore: release x.y.z"
git tag vx.y.z && git push --follow-tags
gh release create vx.y.z --generate-notes   # 附上 npm pack 产物作为存档
# 最后一步：对齐市场条目 tarball 行并提 PR（见「dshmarket 收录」）
```

npm 侧：

- 包名 `dsh-noesia`，无 scope，`publishConfig.access = "public"`。
- `package.json` 的 `repository` 必须指回本仓库，否则 dshmarket 不会把包与条目关联。
- 首次发布一个新包名时，npm 可能只留下 `0.0.0-stage` 占位。判断成败看 `registry.npmjs.org/dsh-noesia` 的 `dist-tags.latest` 与 `dist.tarball` 能否下载，不看 `npm publish` 的回显。

GitHub 侧：

- tag 与 Release 作为归档，附件是 `npm pack` 生成的 tgz，供不想走 npm 的人手动下载。
- 市场条目的 `tarball:` 行是发布步骤的一部分，必须随版本对齐到新的 Release 资产地址（见下节）。发版不完整 = 条目还指向旧版本。

## dshmarket 收录

条目位于市场仓库 `data/plugins/raydoomed__dsh-noesia.yml`，一个仓库一个文件：

```yaml
url: https://github.com/raydoomed/dsh-noesia
name: raydoomed/dsh-noesia
category: voice
description:
  en: ...
  zh: ...
icon: https://raw.githubusercontent.com/raydoomed/dsh-noesia/main/icon.png
tarball: https://github.com/raydoomed/dsh-noesia/releases/download/vx.y.z/dsh-noesia-x.y.z.tgz
```

- npm 映射由市场从 registry 自动采集，条目里**没有** npm 字段可填，手写 `npm:` 会被校验拒绝。
- 卡片的版本号与下载量在探针收录后自动出现；探针每日运行，最长约 24 小时。
- `tarball:` 行探针不管，每次发版手动改成新版本 Release 资产地址并提 PR（只改这一行，别整文件重写，中文 YAML 容易被编码搞坏）。
- 只能改自己那一行；市场 README 是生成物，不要手工编辑。
