# Obsidian 写作热力图

在 Obsidian 主页回看每天的新增字数。插件按设置中的目录统计写作增量，支持主设备与其他设备的日志汇总，并提供创作灵感和 Inbox 处理看板。

![写作热力图样式示例](demo/writing-heatmap.png)

## 手动安装

1. 在目标 Obsidian 库的 .obsidian/plugins/ 下建 local-writing-heatmap 文件夹，把 manifest.json、main.js 和 styles.css 复制进去。
2. 在 Obsidian 的第三方插件设置中启用「写作热力图」，按需设置要统计的目录。
3. 在主页笔记中添加 writing-heatmap 代码块。下面提供可复制的写法。

```writing-heatmap
```

在 Node.js 中运行 node verify.cjs，可检查字数统计、时间范围、多设备日志合并和看板逻辑。此仓库只包含插件文件、测试和样式示例。插件按设置将记录写入当前 Vault。
