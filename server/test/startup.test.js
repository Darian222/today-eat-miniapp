import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'

test('独立启动入口可用，临时本机管理员口令能访问后台', { timeout: 10000 }, async t => {
  const cwd = fileURLToPath(new URL('../', import.meta.url))
  const child = spawn(process.execPath, ['src/index.js','--local-admin'], {
    cwd, windowsHide:true, stdio:['ignore','pipe','pipe'],
    env:{ ...process.env,PORT:'0',HOST:'127.0.0.1',DATABASE_PATH:':memory:',ADMIN_TOKEN:'',DEMO_DATA:'false',LLM_API_KEY:'',LLM_MODEL:'' }
  })
  let output = '', errorOutput = ''
  child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8')
  child.stdout.on('data', data => {output += data})
  child.stderr.on('data', data => {errorOutput += data})
  t.after(async()=>{if(child.exitCode===null){child.kill();await once(child,'exit')}})
  let base
  for(let n=0;n<100;n++){
    base=output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
    if(base)break
    if(child.exitCode!==null)throw new Error(`Startup failed: ${errorOutput}`)
    await new Promise(r=>setTimeout(r,40))
  }
  assert.ok(base,'服务启动后应输出监听地址')
  const health=await (await fetch(base+'/api/health')).json()
  assert.equal(health.recipeCount,32)
  const token=output.match(/Temporary admin token \(valid until restart\): ([a-f0-9]+)/)?.[1]
  assert.ok(token)
  const stats=await fetch(base+'/api/admin/stats',{headers:{Authorization:`Bearer ${token}`}})
  assert.equal(stats.status,200)
  const html=await fetch(base+'/admin')
  assert.equal(html.status,200)
  assert.match(await html.text(),/菜谱工作台/)
})
