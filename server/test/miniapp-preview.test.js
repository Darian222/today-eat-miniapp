import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { pagePreview } from '../scripts/miniapp-preview.js'

test('所有注册用户页面及兼容入口可生成有边界说明的只读静态预览', async () => {
  const app=JSON.parse(await fs.readFile(new URL('../../app.json',import.meta.url),'utf8'))
  for (const route of app.pages) {
    const html=await pagePreview(route)
    assert.ok(html.includes('非微信运行环境'))
    assert.ok(html.includes('教学测试数据'))
    assert.ok(html.includes('page-shell'))
    assert.ok(!html.includes('{{'))
  }
})

test('预览正确显示绑定的输入文本并转义内容，不执行用户HTML', async () => {
  const html=await pagePreview('pages/assistant/assistant',{message:'<img src=x> & 测试文字'})
  assert.ok(html.includes('&lt;img src=x&gt; &amp; 测试文字</textarea>'))
  assert.ok(!html.includes('<img src=x>'))
})

test('预览只支持注册的用户页面，按指定宽度转换rpx', async () => {
  const small=await pagePreview('pages/index/index',{}, {width:320})
  assert.ok(small.includes('font-size: 19.626666666666665px')) // 46rpx × 320/750
  await assert.rejects(()=>pagePreview('../server/src/index'),/Unsupported/)
  await assert.rejects(()=>pagePreview('pages/recipes/recipes',{}, {width:100}),/Unsupported/)
})

test('家庭为主入口，推荐页保留三个模式，旧菜谱页仅显示跳转或重试', async () => {
  const home = await pagePreview('pages/index/index')
  assert.equal((home.match(/class="mode-button(?: active)?\s*"/g) || []).length, 3)
  assert.ok(home.includes('随机推荐') && home.includes('喜好推荐') && home.includes('减脂期推荐'))
  assert.ok(home.includes('饮食助手') && home.includes('逛逛菜单'))
  assert.ok(!home.includes('进入智能推荐'))
  assert.equal((home.match(/class="preview-tab(?: current)?\s*"/g) || []).length, 5)
  assert.match(home, /class="preview-tab current"><img[^>]+><span>推荐<\/span>/)
  const family = await pagePreview('pages/family/family', { loading: false, loginRequired: true })
  assert.ok(family.includes('一家人的健康餐桌') && family.includes('微信登录'))
  assert.match(family, /class="preview-tab current"><img[^>]+><span>家庭<\/span>/)
  const redirect = await pagePreview('pages/recipes/recipes')
  assert.ok(redirect.includes('正在打开首页推荐'))
  assert.ok(!redirect.includes('为你推荐') && !redirect.includes('recipe-pick'))
  assert.ok(!redirect.includes('preview-tab current'))
  const failed = await pagePreview('pages/recipes/recipes', { redirectError: true, destination: '菜谱菜单' })
  assert.ok(failed.includes('重新打开菜谱菜单'))
})
