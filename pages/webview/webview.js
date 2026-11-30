Page({
  data: { url: '' },
  onLoad(query) {
    const url = decodeURIComponent(query.url || '')
    if (/^https:\/\/([^/]+\.)?(douyin\.com|iesdouyin\.com|bilibili\.com)\//.test(url)) {
      this.setData({ url })
    } else {
      wx.showToast({ title: '视频链接不可用', icon: 'none' })
    }
  },
  onCopyLink() {
    if (this.data.url) wx.setClipboardData({ data: this.data.url })
  }
})
