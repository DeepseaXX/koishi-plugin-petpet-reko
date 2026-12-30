# `@deepseaxx/koishi-plugin-petpet-reko`

[![GitHub](https://img.shields.io/badge/GitHub-DeepseaXX%2Fkoishi--plugin--petpet--reko-181717?logo=github)](https://github.com/DeepseaXX/koishi-plugin-petpet-reko)
[![npm](https://img.shields.io/npm/v/@deepseaxx/koishi-plugin-petpet-reko?logo=npm&color=CB3837)](https://www.npmjs.com/package/@deepseaxx/koishi-plugin-petpet-reko)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](./LICENSE)

- **GitHub 仓库**：<https://github.com/DeepseaXX/koishi-plugin-petpet-reko>
- **npm 包地址**：<https://www.npmjs.com/package/@deepseaxx/koishi-plugin-petpet-reko>

基于 `@napi-rs/canvas` + `gifenc` + `gifuct-js` 原生渲染的 **零浏览器依赖** Koishi 摸摸头 / 表情包生成插件。

本项目重构自 [Dituon/petpet](https://github.com/Dituon/petpet)，完整保留原版指令体系与操作手感，同时按照 Koishi v4 规范提供服务注册、可视化配置、`database` 持久化与多适配器支持，并针对 **QQ 官方机器人 (`@koishijs/plugin-adapter-qq`)** 与 **OneBot (`koishi-plugin-adapter-onebot`)** 进行了深度兼容适配。

## 主要特性

- **零外部浏览器依赖**：无需启动 Puppeteer / Chromium，直接通过 `@napi-rs/canvas` (Rust Skia) 与纯 JS GIF 编解码器完成图像合成、五点透视变形、文字排版与 16 种像素滤镜。
- **100% 兼容新旧模板**：同时支持新版 `template.json` 与旧版 `data.json`，支持动态长度表达式（`vw`/`vh`/`cw`/`ch`/`min`/`max`/`<id>_width`）、嵌套默认值文本（如 `${0:-${to:-ta}}`）、动态 GIF 套娃合成与 GIF 尺寸上限等比缩放。
- **双源模板加载**：
  - **网络通畅时自动拉取**：默认开启 `autoUpdate`，首次启动会自动从远程仓库（默认优先 `DeepseaXX/petpet-templates`，其次 `Dituon/petpet-templates`）按 MD5 增量下载模板与字体至 `data/petpet-reko/`，无需手动操作；
  - **网络不通时手动导入**：若服务器无法直连 GitHub，可配合 Koishi 的 `proxy-agent` 插件、在 `repositoryUrls` 填入可访问的镜像地址，或手动下载模板仓库压缩包（ZIP）解压后将 `templates/` 与 `fonts/` 放入 `data/petpet-reko/`（也可直接把解压出的仓库根目录或 `templates` 目录路径填进 `extraTemplateDirs`），随后执行 `pet.reload` 即可生效。
- **双适配器深度适配**：
  - `adapter-qq`：自动剥离首部唤醒 `@机器人` 与可选 `/` 前缀；OpenID 直拼 `q.qlogo.cn/qqapp/{appId}/{openId}/640` 头像；当 32 位 OpenID 无法获取昵称时自动置空以触发模板默认值（如“誓死效忠ta”），避免乱码入图；合并转发不支持时自动降级为瀑布流预览图或分段文本。
  - `adapter-onebot`：支持 QQ 头像多尺寸拉取、群头像、LRU 历史消息图片缓存池回查引用图片、数字 QQ 号直传及合并转发列表。

## 快速开始

1. 在 Koishi 插件市场或工作区启用 `@deepseaxx/koishi-plugin-petpet-reko`。
2. 首次启动会自动同步模板与字体至 `data/petpet-reko/`（也可在配置中将 `extraTemplateDirs` 指向本地模板目录）。
3. 在群聊或私聊中使用：
   - `pet`：查看瀑布流模板预览图（或按配置发送文本/随机表情）
   - `摸` / `摸 @群友` / `@群友 舔屏` / `誓死效忠 @群友`：免前缀关键词直发
   - `就是我 [图片]` / `[回复图片] 干嘛`：使用附带或引用的图片生成表情

## 指令列表

| 指令 | 别名 | 说明 |
| --- | --- | --- |
| `pet [模板] [...参数]` | `表情`、`petpet` | 查看模板列表或指定模板生成 |
| `pet.on <目标>` | `开启` | 本群开启指定模板或 `all`/`at`/`image`/`command`/`command_head` |
| `pet.off <目标>` | `关闭`、`禁用` | 本群禁用指定模板或交互开关 |
| `pet.prob <概率>` | `概率` | 设置本群戳一戳随机触发表情概率（如 `30%` 或 `0.3`） |
| `pet.cooldown <毫秒>` | `冷却` | 设置本群触发冷却时间 |
| `pet.reload` | `重载` | 热重载本地与缓存模板及字体（需 3 级权限） |
| `pet.update` | `更新` | 从远程仓库增量同步模板与字体（需 3 级权限） |

## 开源协议与致谢

本项目遵循 **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)** 开源，完整协议正文见 [LICENSE](./LICENSE)。

特别致谢原项目 [Dituon/petpet](https://github.com/Dituon/petpet) 及模板仓库 [Dituon/petpet-templates](https://github.com/Dituon/petpet-templates) 的作者 `Dituon` 与所有模板贡献者。
