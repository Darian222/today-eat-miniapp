const MODE_COPY = Object.freeze({
  random: {
    title: '今天吃什么，交给这一签',
    description: '按你这一餐的想法，帮你选一道。',
    actionLabel: '帮我选一道'
  },
  preference: {
    title: '选一道你爱吃的',
    description: '从喜欢的口味出发，找到合适的一餐。',
    actionLabel: '推荐我爱吃的'
  },
  'fat-loss': {
    title: '这一餐，吃得合适些',
    description: '参考你的身体资料和营养目标，为这一餐选菜。',
    actionLabel: '为我安排这一餐'
  }
})

// Presentation only: callers retain all account, ingredient and nutrition
// checks before recommending. A cached catalog is usable only when the caller
// has already established that account restrictions are not blocked.
function homePresentation({
  mode = 'random',
  catalogConnected = false,
  catalogLoading = false,
  onlineSignalsLoading = false,
  accountConstraintsBlocked = false,
  hasSession = false,
  bodyReady = false,
  bodyEditing = false,
  candidateCount = 0,
  nutritionMissingCount = 0
} = {}) {
  if (catalogLoading || onlineSignalsLoading) {
    return {
      title: '正在为你准备这一餐',
      description: onlineSignalsLoading ? '正在确认你的忌口和饮食习惯，请稍候。' : '正在准备可选菜谱，请稍候。',
      actionLabel: '请稍候…',
      action: 'retry',
      busy: true,
      needsAttention: false
    }
  }

  if (accountConstraintsBlocked) {
    return {
      title: hasSession ? '先确认你的饮食限制' : '登录后再为你推荐',
      description: hasSession
        ? '暂时无法确认你的过敏和忌口，请联网重试；也可以先浏览菜单。'
        : '需要先确认你的过敏和饮食限制，也可以先浏览菜单。',
      actionLabel: hasSession ? '重新尝试' : '微信登录',
      action: hasSession ? 'retry' : 'login',
      busy: false,
      needsAttention: true
    }
  }

  if (!catalogConnected) {
    return {
      title: '先准备好这一餐的菜谱',
      description: hasSession ? '暂时未能获取菜谱，请联网后再试。' : '登录后即可获取菜谱，并保存你的口味与收藏。',
      actionLabel: hasSession ? '重新尝试' : '微信登录',
      action: hasSession ? 'retry' : 'login',
      busy: false,
      needsAttention: true
    }
  }

  if (mode === 'fat-loss' && (!bodyReady || bodyEditing)) {
    return {
      title: bodyEditing && bodyReady ? '确认这次身体资料' : '先了解你的身体情况',
      description: bodyEditing && bodyReady
        ? '核对并保存修改，再安排适合这一餐的菜。'
        : '填写身高、体重和活动量，为你估算这一餐的目标。',
      actionLabel: bodyEditing && bodyReady ? '核对并保存资料' : '填写身体资料',
      action: 'body',
      busy: false,
      needsAttention: true
    }
  }

  if (!Number.isFinite(candidateCount) || candidateCount <= 0) {
    return {
      title: '试着换一组条件',
      description: mode === 'fat-loss' && nutritionMissingCount > 0
        ? '有些菜谱的营养资料还不完整，可以调整用餐条件后再试。'
        : '暂时没有合适菜谱，保留忌口，试试调整口味或用餐人数。',
      actionLabel: '调整用餐条件',
      action: 'filters',
      busy: false,
      needsAttention: true
    }
  }

  return {
    ...(MODE_COPY[mode] || MODE_COPY.random),
    action: 'start',
    busy: false,
    needsAttention: false
  }
}

module.exports = { homePresentation }
