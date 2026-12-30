export default {
  commands: {
    pet: {
      description: '生成摸摸头/表情包或查看可用模板列表',
      messages: {
        'not-found': '未找到名为「{0}」的表情模板。',
        'no-templates': '当前没有可用模板（可能是首次自动下载失败）。请检查网络/代理后执行 pet.update，或手动下载模板包解压至数据目录（或配置 extraTemplateDirs）后执行 pet.reload。',
        'render-failed': '模板「{0}」渲染失败，请检查日志。',
        'no-permission': '权限不足，仅管理员可执行此操作。',
        'missing-target': '请指定要操作的模板名或开关项（all / at / image / command / command_head）。',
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
    },
    'pet.off': {
      description: '在本群禁用指定模板或交互开关',
    },
    'pet.prob': {
      description: '设置本群戳一戳随机触发表情的概率',
    },
    'pet.cooldown': {
      description: '设置本群触发冷却时间（毫秒）',
    },
    'pet.reload': {
      description: '热重载本地与缓存模板及字体',
    },
    'pet.update': {
      description: '从远程仓库增量同步模板与字体',
    },
  },
}
