// Read-only visual approximation of actual WXML/WXSS, NOT a WeChat runtime.
import fs from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
const root = new URL('../../', import.meta.url)
function previewDefinition(pagePath) {
  const project = fileURLToPath(root), cache = new Map()
  const wx = { getStorageSync: () => '', setStorageSync: () => { throw new Error('Static preview must not write storage') } }
  function load(full) {
    const resolved = path.resolve(full.endsWith('.js') ? full : full+'.js')
    const relative = path.relative(project,resolved)
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Preview module is outside project')
    if (cache.has(resolved)) return cache.get(resolved)
    const module = {exports:{}}, sandbox = {module,exports:module.exports,wx,console,getApp:()=>({globalData:{}})}
    let page
    sandbox.Page = definition => { page = definition }
    sandbox.require = name => {
      if (!name.startsWith('.')) throw new Error('Preview only supports local mini-program modules')
      return load(path.resolve(path.dirname(resolved),name))
    }
    vm.runInNewContext(readFileSync(resolved,'utf8'),sandbox,{filename:resolved,timeout:1000})
    const result = page || module.exports
    cache.set(resolved,result)
    return result
  }
  return load(fileURLToPath(new URL(pagePath+'.js',root)))
}
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
function expression(value, data) { return vm.runInNewContext(`(${value})`, data, { timeout: 100 }) }
function interpolate(value, data) { return value.replace(/{{([\s\S]*?)}}/g, (_, code) => escape(expression(code, data))) }
function parse(source) {
  const tree = { children: [] }, stack = [tree]
  const token = /<!--[\s\S]*?-->|<(\/?)([\w-]+)((?:[^"'<>]|"[^"]*"|'[^']*')*)>/g
  let previous = 0, match
  while ((match = token.exec(source))) {
    if (match.index > previous) stack.at(-1).children.push({ text: source.slice(previous, match.index) })
    previous = token.lastIndex
    if (match[0].startsWith('<!--')) continue
    if (match[1]) {
      if (stack.at(-1).tag !== match[2]) throw new Error(`Unbalanced WXML: ${match[2]}`)
      stack.pop(); continue
    }
    const attrs = Object.fromEntries([...match[3].matchAll(/([\w:-]+)(?:\s*=\s*"([^"]*)"|\s*=\s*'([^']*)')?/g)].map(m => [m[1], m[2] ?? m[3] ?? 'true']))
    const node = { tag: match[2], attrs, children: [] }; stack.at(-1).children.push(node)
    if (!/\/\s*$/.test(match[3])) stack.push(node)
  }
  if (stack.length !== 1) throw new Error('Unclosed WXML')
  return tree.children
}
function render(nodes, data) {
  let selected = false
  return nodes.map(node => {
    if (node.text !== undefined) return interpolate(node.text, data)
    const a = node.attrs
    const condition = value => Boolean(expression(value.replace(/^{{|}}$/g, ''), data))
    if ('wx:if' in a) { selected = condition(a['wx:if']); if (!selected) return '' }
    else if ('wx:elif' in a) { if (selected) return ''; selected = condition(a['wx:elif']); if (!selected) return '' }
    else if ('wx:else' in a || node.elseBranch) { if (selected) return ''; selected = true }
    else selected = false
    if (a['wx:for']) {
      const items = expression(a['wx:for'].replace(/^{{|}}$/g, ''), data)
      const attrs = { ...a }; delete attrs['wx:for']; delete attrs['wx:if']
      return items.map((item, index) => render([{ ...node, attrs }], { ...data, [a['wx:for-item'] || 'item']: item, [a['wx:for-index'] || 'index']: index })).join('')
    }
    const map = { view: 'div', text: 'span', image: 'img', 'scroll-view': 'div', picker: 'div', block: 'div', 'checkbox-group': 'div', checkbox: 'input', switch: 'input' }
    const tag = map[node.tag] || node.tag
    const htmlAttrs = { ...a }
    if (node.tag === 'scroll-view' && a['scroll-x']) htmlAttrs.class = (a.class || '') + ' preview-scroll-x'
    if (node.tag === 'checkbox' || node.tag === 'switch') { htmlAttrs.type = 'checkbox'; htmlAttrs.class = (a.class || '') + ' preview-check' }
    let attributes = Object.entries(htmlAttrs).filter(([key]) => ['class','id','src','alt','placeholder','value','type','style','aria-label'].includes(key)).map(([key,value]) => ` ${key}="${interpolate(value,data)}"`).join('')
    for (const key of ['disabled','checked']) if (a[key] && condition(a[key])) attributes += ` ${key}`
    if (a.hidden && condition(a.hidden)) return ''
    const body = tag === 'textarea' && a.value ? interpolate(a.value,data) : render(node.children,data)
    return `<${tag}${attributes}>${body}${tag === 'input' || tag === 'img' ? '' : `</${tag}>`}`
  }).join('')
}
export async function pagePreview(pagePath, overrides = {}, options = {}) {
  const app = JSON.parse(await fs.readFile(new URL('app.json',root),'utf8'))
  if (!app.pages.includes(pagePath) || !/^pages\/[a-z-]+\/[a-z-]+$/.test(pagePath)) throw new Error('Unsupported preview page')
  const width = options.width ?? 390
  if (!Number.isInteger(width) || width < 320 || width > 800) throw new Error('Unsupported preview width')
  const page = previewDefinition(pagePath)
  page.data = JSON.parse(JSON.stringify(page.data))
  page.setData = patch => Object.assign(page.data,patch)
  // These local read-only loaders see only an empty storage stub. Never invoke login,
  // networking, account mutation or local-state writes while making a preview.
  if (pagePath === 'pages/menu/menu' && page.loadFoods) page.loadFoods()
  if (pagePath === 'pages/history/history') { page.resetQueryDates(); page.loadHistory() }
  // Settings' runtime loader migrates feedback. Its initial empty summary is
  // sufficient for this read-only preview and must not run that migration.
  const data = {...page.data,...overrides}
  const source = (await fs.readFile(new URL(pagePath+'.wxml',root),'utf8')).replace(/\bwx:else(?=[\s>])/g,'wx:else="true"')
  const css = (await fs.readFile(new URL('app.wxss',root),'utf8') + await fs.readFile(new URL('styles/cloud.wxss',root),'utf8') + await fs.readFile(new URL(pagePath+'.wxss',root),'utf8'))
    .replace(/@import\s+"[^"]+"\s*;/g,'')
    .replace(/(?<![\w.-])(page|view|text|scroll-view|picker|checkbox-group|checkbox|switch)(?![\w-])/g,tag=>({page:'body',view:'div',text:'span','scroll-view':'div',picker:'div','checkbox-group':'div',checkbox:'input',switch:'input'}[tag]))
    .replace(/([\d.]+)rpx/g,(_,n)=>`${Number(n)*width/750}px`)
  const config = JSON.parse(await fs.readFile(new URL(pagePath+'.json',root),'utf8'))
  const tabIndex = app.tabBar.list.findIndex(tab => tab.pagePath === pagePath)
  const tabs = tabIndex < 0 ? '' : '<div class="preview-tabs">'+(await Promise.all(app.tabBar.list.map(async (tab,index)=>`<div class="preview-tab ${index===tabIndex?'current':''}"><img alt="" src="data:image/png;base64,${(await fs.readFile(new URL(index===tabIndex?tab.selectedIconPath:tab.iconPath,root))).toString('base64')}"><span>${escape(tab.text)}</span></div>`))).join('')+'</div>'
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}button,input,textarea{font:inherit;box-sizing:border-box}button{border:0;line-height:2.5}span{white-space:pre-wrap}.preview-scroll-x{overflow-x:auto;max-width:100%;scrollbar-width:none}.preview-check{width:16px;height:16px;accent-color:#657f51}.preview-note{font:10px system-ui;text-align:center;padding:8px;background:#e6eadc;color:#45583b}.preview-nav{padding:13px;text-align:center;font:600 15px system-ui}.preview-tabs{position:fixed;z-index:9;bottom:0;left:0;right:0;display:flex;padding:8px 0 10px;border-top:1px solid #e2e6d8;background:white}.preview-tab{flex:1;display:flex;flex-direction:column;align-items:center;gap:3px;font-size:11px;color:#7b8274}.preview-tab.current{color:#bb5433}.preview-tab img{width:23px;height:23px}${css}</style><div class="preview-note">真实WXML/WXSS静态近似 · 非微信运行环境 · 教学测试数据</div><div class="preview-nav">${escape(config.navigationBarTitleText || app.window.navigationBarTitleText)}</div>${render(parse(source),data)}${tabs}</html>`
}
export async function homePreview() {
  let page
  const file = new URL('pages/index/index.js', root)
  vm.runInNewContext(await fs.readFile(file, 'utf8'), { require: createRequire(file), Page: value => { page = value } }, { filename: fileURLToPath(file) })
  const data = { ...page.data, candidateCount: 0 }
  // Use initial empty data, rather than claiming a live user/recommendation result.
  const source = (await fs.readFile(new URL('pages/index/index.wxml', root), 'utf8')).replace(/\bwx:else(?=[\s>])/g, 'wx:else="true"')
  const css = (await fs.readFile(new URL('app.wxss', root),'utf8') + await fs.readFile(new URL('pages/index/index.wxss', root),'utf8'))
    .replace(/(?<![\w.-])(page|view|text|scroll-view|picker)(?![\w-])/g,tag=>({page:'body',view:'div',text:'span','scroll-view':'div',picker:'div'}[tag]))
    .replace(/([\d.]+)rpx/g,(_,n)=>`${Number(n)*390/750}px`)
  const app = JSON.parse(await fs.readFile(new URL('app.json',root),'utf8'))
  const tabs = await Promise.all(app.tabBar.list.map(async tab => {
    const current = tab.pagePath === 'pages/index/index'
    return `<div class="preview-tab ${current?'current':''}"><img alt="" src="data:image/png;base64,${(await fs.readFile(new URL(current?tab.selectedIconPath:tab.iconPath,root))).toString('base64')}"><span>${escape(tab.text)}</span></div>`
  }))
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}button{font:inherit;border:0;line-height:2.5}span{white-space:pre-wrap}.preview-note{font:10px system-ui;text-align:center;padding:7px;background:#e6eadc;color:#45583b}.preview-nav{padding:13px;text-align:center;font:600 15px system-ui}.preview-tabs{position:fixed;bottom:0;left:0;right:0;background:white;border-top:1px solid #e4e7df;display:flex;padding:8px 0 10px}.preview-tab{flex:1;display:flex;flex-direction:column;align-items:center;gap:3px;font-size:11px;color:#7b8274}.preview-tab img{width:23px;height:23px}.preview-tab.current{color:#bb5433}${css}</style><div class="preview-note">小程序静态样式预览 · 非微信运行环境 · 初始空数据</div><div class="preview-nav">今天吃食</div>${render(parse(source),data)}<div class="preview-tabs">${tabs.join('')}</div></html>`
}
