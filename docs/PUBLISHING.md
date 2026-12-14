# 公开发布清单

当前状态：插件 v1.0.0 已在当前 DSH profile 安装并启用；另已用临时 `DSH_HOME` 的干净 profile 从 `.tgz` 安装成功，并用 `--dump-config` 确认组合配置包含本插件。本地发布包已生成。公开发布到社区插件目录还需要一个公开 GitHub 仓库及对应账号权限。

目标公开仓库已确定：<https://github.com/suger93c-sudo/dsh-rental-advisor>。本地 `origin` 已指向该仓库，等待拥有推送权限的账号完成首次 `git push -u origin main`。

## 1. 准备 GitHub 仓库

1. 在拟发布的 GitHub 账号下创建仓库并 push 本目录（`.gitignore` 已排除 `.memsearch/` 和 `release/`）。
2. 仓库需要声明 `dsh.bundle`（本包已在 `package.json` 声明），并添加 `dsh-plugin` topic。
3. 社区目录要求仓库创建满 1 天；这是一个等待条件，不能靠补提交加速。

本地可先执行：

```powershell
git init -b main
git add .
git commit -m "Initial release: Beijing rental advisor for DeepSeek Harness"
git remote add origin <你的 GitHub 仓库地址>
git push -u origin main
```

## 2. 发布产物

`release/` 中已有两种包：

- `dsh-rental-advisor-1.0.0.tgz`：npm/pnpm pack 生成的规范发布包，可附加到 GitHub Release（tag 建议 `v1.0.0`）。
- `dsh-rental-advisor-1.0.0.zip`：包含测试与测试样例的完整源码包，适合本地解压后核对与测试。

如之后公开发到 npm，需要在 `package.json` 加上指向该 GitHub 仓库的 `repository` 字段，再在已登录的发布环境执行 `npm publish`。当前没有发布账号，尚未执行。

## 3. 提交社区目录

向 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 提 PR，只新增一个文件 `data/plugins/<owner>__<repo>.yml`。本仓库的条目内容如下：

```yaml
url: https://github.com/suger93c-sudo/dsh-rental-advisor
name: suger93c-sudo/dsh-rental-advisor
category: tools
description:
  en: Searches public Beijing rental listings, ranks up to eight matches, inspects listing photos when needed, and refines results from conversational feedback.
  zh: 在北京公开租房来源中搜索房源，按条件筛选排序，最多推荐八套，支持看图核验和对话反馈重搜。
```

对应文件路径应为 `data/plugins/suger93c-sudo__dsh-rental-advisor.yml`。

仓库创建时间为 2026-12-14 13:37:31 UTC；社区要求仓库创建满 1 天，因此最早可在 2026-12-15 13:37:31 UTC（北京时间 21:37:31）之后提交收录。

可选图标已备好：`assets/icon-180.png` 是由插件 `icon.svg` 导出的 180px 位图。把仓库推送到 GitHub 后，可以在条目里添加（社区目录只接受 GitHub 托管的位图）：

```yaml
icon: https://raw.githubusercontent.com/suger93c-sudo/dsh-rental-advisor/main/assets/icon-180.png
```

不用 `icon` 字段时会使用仓库所有者头像。

## 4. 上架后复核

- 在 DSH 中确认插件出现在插件市场/目录，安装后四个工具和 `beijing-rental-advisor` skill 正常加载。
- 用新的 DSH 会话确认首问只有一句：“你想找一个什么样的房子？”。
- 目录站和插件的站点构建由社区自动完成；不要手改目录仓库自动生成的 README。
- 若目录条目里使用 `tarball`，它必须是 GitHub Release 托管的 HTTPS `.tgz` 地址；使用版本化文件名时应指向固定 tag。
