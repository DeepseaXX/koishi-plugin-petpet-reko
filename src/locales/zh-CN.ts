export default {
  commands: {
    pet: {
      description: '生成摸摸头/表情包或查看可用模板列表',
      usage: [
        '示例：pet 摸 @某人  或直接发送图片配合：pet 誓死效忠',
        '指定文本：使用 -t "文本"（含空格请加引号，多段文本用 | 分隔）',
        '  · 单段/整句：pet 誓死效忠 -t "大家"  /  pet 好消息 -t "发工资了！"',
        '  · 多段文本：pet 问 -t "张三|不知道|算了"',
      ].join('\n'),
      options: {
        text: '指定模板文本内容（含空格请加引号，多段可用 | 分隔）',
      },
      messages: {
        'not-found': '未找到名为「{0}」的表情模板。请发送 pet 查看模板列表；如需指定文字请使用 -t "文本"（如：pet 誓死效忠 -t "大家"）。',
        'no-templates': '当前没有可用模板（可能是首次自动下载失败）。请检查网络/代理后执行 pet.update，或手动下载模板包解压至数据目录（或配置 extraTemplateDirs）后执行 pet.reload。',
        'render-failed': '模板「{0}」渲染失败，请检查日志。如需指定文本可使用：pet {0} -t "文本"（多段用 | 分隔）。',
        'no-permission': '权限不足，仅管理员可执行此操作。',
        'missing-target': '请指定要操作的模板名或开关项（all / at / image / command / command_head）。',
        'missing-template': '请指定要查询的模板名或别名（如：pet.info 摸）。',
        'puppeteer-unavailable': '未检测到可用的 puppeteer 服务，已自动降级为纯文本列表：',
        enabled: '已开启：{0}',
        disabled: '已禁用：{0}',
        'invalid-number': '请输入有效的非负数值。',
        'prob-updated': '已将本群戳一戳触发概率设置为 {0}%。',
        'cooldown-updated': '已将本群触发冷却时间设置为 {0} 毫秒。',
        reloaded: '重载完成：共加载 {0} 个模板、{1} 个字体。',
        updating: '正在从远程仓库同步模板与字体，请稍候…',
        updated: '同步完成：新增 {0} 个模板，更新 {1} 个模板，下载 {2} 个字体，错误 {3} 项。',
        'update-failed': '远程拉取失败：{0}',
      },
    },
    'pet.on': {
      description: '在本群开启指定模板或交互开关',
      usage: '示例：pet.on 摸  /  pet.on all  /  pet.on at（可选开关：all / at / image / command / command_head）',
    },
    'pet.off': {
      description: '在本群禁用指定模板或交互开关',
      usage: '示例：pet.off 摸  /  pet.off all  /  pet.off image（可选开关：all / at / image / command / command_head）',
    },
    'pet.prob': {
      description: '设置本群戳一戳随机触发表情的概率',
      usage: '示例：pet.prob 0.3  或  pet.prob 30%（设为 0 则关闭本群戳一戳触发）',
    },
    'pet.cooldown': {
      description: '设置本群触发冷却时间（毫秒）',
      usage: '示例：pet.cooldown 3000（设为 0 则取消冷却）',
    },
    'pet.reload': {
      description: '热重载本地与缓存模板及字体',
      usage: '重新扫描数据目录与 extraTemplateDirs 中的模板和字体并刷新预览缓存。',
    },
    'pet.update': {
      description: '从远程仓库增量同步模板与字体',
      usage: '默认增量同步；使用 pet.update -f 可强制按 MD5 校验并覆盖重新拉取。',
      options: {
        force: '强制按 MD5 校验并覆盖重新拉取',
      },
    },
    'pet.list': {
      description: '查看当前仓库模式（本地/远程）及全部模板与别名列表',
      usage: '示例：pet list（默认按设置回复）、pet list -i（图片，需 puppeteer）、pet list -w（纯文本，支持合并转发）',
      options: {
        image: '使用 Puppeteer 渲染图片发送（需安装 koishi-plugin-puppeteer）',
        word: '使用纯文本列表发送（过长时在支持的平台自动合并转发）',
      },
    },
    'pet.info': {
      description: '查看指定模板的别名、收图数量、是否接受文本及来源信息',
      usage: '示例：pet.info 摸  /  pet.info 誓死效忠',
    },
    'pet.use': {
      description: '强制按模板名匹配并生成表情（绕过子命令名冲突）',
      usage: '示例：pet use list @某人  /  pet.use info',
      options: {
        text: '指定模板文本内容（含空格请加引号，多段可用 | 分隔）',
      },
    },
  },
}
