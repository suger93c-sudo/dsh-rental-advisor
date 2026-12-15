# 公开发布清单

当前状态：插件 v1.3.0 已在当前 DSH profile 安装并启用；此前也用临时 `DSH_HOME` 的干净 profile 从 v1.1.0 `.tgz` 安装成功，并用 `--dump-config` 确认组合配置包含本插件。v1.3.0 发布前完成 25/25 单元测试、27 个模拟用户场景的 27/27 自测，并在当前 profile 用真实工具重载验证通勤估算、距离排序和硬条件。

公开仓库为 <https://github.com/suger93c-sudo/dsh-rental-advisor>，`main`、tag `v1.0.0`、`v1.1.0`、`v1.2.0` 和 `v1.3.0` 已推送。四个 GitHub Release 均附有 `.tgz`、`.zip` 和 `SHA256SUMS.txt`；仓库已添加 `dsh-plugin` 等 topic。社区目录收录 PR 已提交：[awesome-dsh-plugin#23067](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/23067)。PR 目前只有一项新增文件，尚未被收录：首次贡献者的 PR 工作流需由目录维护者批准后才会运行。

## 1. 准备 GitHub 仓库

1. 已在拟发布的 GitHub 账号下创建公开仓库并 push 本目录（`.gitignore` 已排除 `.memsearch/` 和 `release/`）。
2. 仓库已声明 `dsh.bundle`（本包已在 `package.json` 声明），并添加 `dsh-plugin` topic。
3. 社区目录要求仓库创建满 1 天；这是一个按仓库创建时间计算的等待条件，不能靠补提交加速。仓库创建时间为 2026-12-14 13:37:31 UTC，最早在北京时间 2026-12-15 21:37:31 之后满足这一收录条件。提前提交的 PR 仍需等待目录的定时复检。

以下命令已实际执行成功（仅作为复现记录）：

```powershell
git init -b main
git add .
git commit -m "Initial release: Beijing rental advisor for DeepSeek Harness"
git remote add origin <你的 GitHub 仓库地址>
git push -u origin main
```

## 2. 发布产物

`release/` 中已有两种包，并已上传到 [GitHub Release v1.3.0](https://github.com/suger93c-sudo/dsh-rental-advisor/releases/tag/v1.3.0)（历史版本仍在 [v1.2.0](https://github.com/suger93c-sudo/dsh-rental-advisor/releases/tag/v1.2.0)、[v1.1.0](https://github.com/suger93c-sudo/dsh-rental-advisor/releases/tag/v1.1.0) 和 [v1.0.0](https://github.com/suger93c-sudo/dsh-rental-advisor/releases/tag/v1.0.0)）：

- `dsh-rental-advisor-1.3.0.tgz`：npm/pnpm pack 生成的规范发布包，可直接安装。
- `dsh-rental-advisor-1.3.0.zip`：包含测试与测试样例的完整源码包，适合本地解压后核对与测试。

Release 下载地址：

```text
https://github.com/suger93c-sudo/dsh-rental-advisor/releases/download/v1.3.0/dsh-rental-advisor-1.3.0.tgz
https://github.com/suger93c-sudo/dsh-rental-advisor/releases/download/v1.3.0/dsh-rental-advisor-1.3.0.zip
https://github.com/suger93c-sudo/dsh-rental-advisor/releases/download/v1.3.0/SHA256SUMS.txt
```

`package.json` 已加上指向该 GitHub 仓库的 `repository` 字段。没有发布到 npm，也不依赖 npm 发布即可完成 DSH 插件市场收录。

## 3. 提交社区目录

向 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 提 PR，只新增一个文件 `data/plugins/<owner>__<repo>.yml`。本仓库的条目内容如下：

```yaml
url: https://github.com/suger93c-sudo/dsh-rental-advisor
name: suger93c-sudo/dsh-rental-advisor
category: tools
description:
  en: Searches public Beijing rental listings, estimates commute time without any API key, strictly enforces chosen communities and verified requirements, shows real listing photos, and refines results from conversational feedback.
  zh: 在北京公开租房来源中搜索房源，默认提供免费通勤时间估算，严格按指定小区与有证据的条件筛选，展示真实房源图，并支持看图核验和对话反馈重搜。
icon: https://raw.githubusercontent.com/suger93c-sudo/dsh-rental-advisor/main/assets/icon-180.png
tarball: https://github.com/suger93c-sudo/dsh-rental-advisor/releases/download/v1.3.0/dsh-rental-advisor-1.3.0.tgz
```

对应文件路径应为 `data/plugins/suger93c-sudo__dsh-rental-advisor.yml`。

上面这份 YAML（`tarball` 已更新到 v1.3.0）已作为唯一新增文件提交到社区仓库的 PR #23067。条目里的图标是仓库内的 180px 位图（社区目录只接受 GitHub 托管的位图），`tarball` 是固定到 `v1.3.0` tag 的 GitHub Release 下载地址。提交时仓库尚未满 1 天，PR 的首次贡献者工作流检查为 `action_required`，目前尚未被收录；后续由目录的定时复检和维护者审核决定。

## 4. 上架后复核

- 在 DSH 中确认插件出现在插件市场/目录，安装后四个工具和 `beijing-rental-advisor` skill 正常加载。
- 用新的 DSH 会话确认首问包含三行：问围绕公司通勤还是现住址附近、问具体要求、邀请提供现住址和公司地址。
- 确认结果文本/图片就绪时，卡片带真实封面图（`previewMarkdown` 指向本地附件，可在 DSH 中直接预览）。没有高德 Key 时，通勤应显示带“估算”字样的免费粗估区间并说明非实际路线、不用于硬筛；配置高德 Key 并核验成功时才显示高德路线结果，未核验的候选要如实标注。目标地址无法定位时应阻断并请用户更换地址；指定小区无匹配时返回空结果。
- 目录站和插件的站点构建由社区自动完成；不要手改目录仓库自动生成的 README。
- 若目录条目里使用 `tarball`，它必须是 GitHub Release 托管的 HTTPS `.tgz` 地址；使用版本化文件名时应指向固定 tag。
