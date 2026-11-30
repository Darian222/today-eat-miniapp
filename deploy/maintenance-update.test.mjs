import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { maintenanceManifest, maintenanceSourceFiles, knownDeploymentSources, buildMaintenanceUpdate } from './build-maintenance-update.mjs'
import { fixtureMarker, installMaintenanceUpdate, auditScripts, publicReferenceFiles } from './ubuntu/install-maintenance-update.mjs'

const hash = value => createHash('sha256').update(value).digest('hex')
const baseline = { ok:true, recipeCount:427, authMode:'wechat', loginReady:true, demoData:false, modelConfigured:false }
function write(root, filename, value) {
  const destination = path.join(root,...filename.split('/'))
  fs.mkdirSync(path.dirname(destination),{recursive:true})
  fs.writeFileSync(destination,value)
}
function snapshot(root) {
  const result = {}
  for (const entry of fs.readdirSync(root,{withFileTypes:true})) {
    const filename=path.join(root,entry.name)
    if (entry.isDirectory()) for (const [name,value] of Object.entries(snapshot(filename))) result[entry.name+'/'+name]=value
    else result[entry.name]=hash(fs.readFileSync(filename))
  }
  return result
}
function setup(t, overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'today-eat-maintenance-fixture-'))
  fs.writeFileSync(path.join(root,'.today-eat-maintenance-fixture'),fixtureMarker)
  t.after(()=>{
    const resolved=fs.realpathSync(root), parent=fs.realpathSync(os.tmpdir())
    assert.equal(path.dirname(resolved).toLowerCase(),parent.toLowerCase())
    assert.ok(path.basename(resolved).startsWith('today-eat-maintenance-fixture-'))
    fs.rmSync(resolved,{recursive:true})
  })
  const target=path.join(root,'app'), delivery=path.join(root,'package')
  const existing = new Map([
    ['server/src/example.js',"export const revision = 'old';\n"],
    ['server/public/theme.css','body {color: green}\n'],
    ['server/catalog/nutrition-reference/references.json','{"items":["old-public-source"]}\n']
  ])
  const contents = new Map([
    ['server/src/example.js',"export const revision = 'new';\n"],
    ['server/public/theme.css','body {color: blue}\n'],
    ['utils/new-shared.js',"module.exports = 'fixture';\n"],
    ['server/scripts/evaluate.js','export const fixture = true;\n'],
    ['server/catalog/nutrition-reference/references.json','{"items":["new-public-source"]}\n'],
    ['server/catalog/nutrition-reference/raw/foods-sr-legacy-20261025.json','{"source":"public-USDA-fixture"}\n']
  ])
  for(const [filename,source] of existing) write(target,filename,source)
  for(const [filename,source] of contents) write(delivery,filename,source)
  const payload=[...contents].map(([filename,source])=>({path:filename,contents:Buffer.from(source)}))
  const manifest=maintenanceManifest(payload,{known:new Map([...existing].map(([name,source])=>[name,[source]])),firstRelease:new Set(existing.keys()),provenance:[{fixture:true}]})
  write(delivery,'maintenance-manifest.json',JSON.stringify(manifest))
  fs.copyFileSync(new URL('./ubuntu/install-maintenance-update.mjs',import.meta.url),path.join(delivery,'install-maintenance-update.mjs'))
  write(delivery,'README.txt','ISOLATED FIXTURE PACKAGE\n')
  write(root,'config/server.env','FIXTURE_SECRET=not-a-real-key\n')
  write(root,'data/recipes.db','ISOLATED NON-SQLITE SENTINEL - MUST REMAIN UNTOUCHED\n')
  const before=snapshot(target), kept={env:hash(fs.readFileSync(path.join(root,'config/server.env'))),db:hash(fs.readFileSync(path.join(root,'data/recipes.db')))}
  const calls={active:0,restart:0,health:0,admin:0,sleep:0}
  const operations={
    isActive:async()=>{calls.active++},
    restart:async()=>{calls.restart++;await overrides.restart?.(calls)},
    health:async()=>{calls.health++;return overrides.health ? overrides.health(calls) : {...baseline}},
    adminStatus:async()=>{calls.admin++;return overrides.adminStatus ? overrides.adminStatus(calls) : 401},
    sleep:async()=>{calls.sleep++}
  }
  const install=()=>installMaintenanceUpdate({packageDirectory:delivery,fixture:{root,operations}})
  const assertPrivateUntouched=()=>{
    assert.equal(hash(fs.readFileSync(path.join(root,'config/server.env'))),kept.env)
    assert.equal(hash(fs.readFileSync(path.join(root,'data/recipes.db'))),kept.db)
  }
  return {root,target,delivery,existing,contents,manifest,before,calls,install,assertPrivateUntouched}
}

test('维护包遇到未知代码版本，所有代码、配置、数据库零写入且不调用服务操作',async t=>{
  const fixture=setup(t)
  write(fixture.target,'server/src/example.js',"export const revision = 'unreviewed';\n")
  const before=snapshot(fixture.root)
  await assert.rejects(fixture.install(),/未知已安装版本/)
  assert.deepEqual(snapshot(fixture.root),before)
  assert.deepEqual(fixture.calls,{active:0,restart:0,health:0,admin:0,sleep:0})
})

test('维护更新备份代码和公开参考、保留配置数据库、成功后重复执行不重启或生成新备份',async t=>{
  const fixture=setup(t), originalMode=fs.statSync(path.join(fixture.target,'server/src/example.js')).mode&0o777
  const result=await fixture.install()
  assert.equal(result.status,'updated')
  assert.equal(result.changedFiles,fixture.contents.size)
  assert.ok(result.backup.startsWith(fixture.root+path.sep+'maintenance-code-backup-'))
  for(const [filename,source] of fixture.contents) assert.equal(fs.readFileSync(path.join(fixture.target,...filename.split('/')),'utf8'),source)
  for(const [filename,source] of fixture.existing) assert.equal(fs.readFileSync(path.join(result.backup,...filename.split('/')),'utf8'),source)
  const backupFiles=Object.keys(snapshot(result.backup))
  assert.ok(!backupFiles.some(name=>/\.env|\.db|config\//.test(name)))
  assert.equal(fs.statSync(path.join(fixture.target,'server/src/example.js')).mode&0o777,originalMode)
  fixture.assertPrivateUntouched()
  assert.equal(fixture.calls.restart,1)
  const backups=fs.readdirSync(fixture.root).filter(name=>name.startsWith('maintenance-code-backup-'))
  const again=await fixture.install()
  assert.equal(again.status,'unchanged')
  assert.equal(again.backup,null)
  assert.equal(fixture.calls.restart,1)
  assert.deepEqual(fs.readdirSync(fixture.root).filter(name=>name.startsWith('maintenance-code-backup-')),backups)
  fixture.assertPrivateUntouched()
})

test('服务重启失败自动还原旧代码、删除新增脚本和目录，配置数据库不变',async t=>{
  const fixture=setup(t,{restart:calls=>{if(calls.restart===1)throw new Error('fixture-restart-failure')}})
  await assert.rejects(fixture.install(),/已恢复原代码/)
  assert.deepEqual(snapshot(fixture.target),fixture.before)
  assert.equal(fixture.calls.restart,2)
  assert.equal(fs.existsSync(path.join(fixture.target,'utils')),false)
  assert.equal(fs.existsSync(path.join(fixture.target,'server/scripts')),false)
  fixture.assertPrivateUntouched()
})

test('重启后健康信息变化触发恢复，不能用 HTTP 200 掩盖菜谱数或登录配置改变',async t=>{
  const fixture=setup(t,{health:calls=>({...baseline,recipeCount:calls.restart===1?0:baseline.recipeCount})})
  await assert.rejects(fixture.install(),/已恢复原代码/)
  assert.deepEqual(snapshot(fixture.target),fixture.before)
  assert.equal(fixture.calls.restart,2)
  assert.equal(fixture.calls.sleep,14)
  fixture.assertPrivateUntouched()
})

test('更新后未登录管理接口异常开放会恢复旧代码',async t=>{
  const fixture=setup(t,{adminStatus:calls=>calls.restart===1?200:401})
  await assert.rejects(fixture.install(),/已恢复原代码/)
  assert.deepEqual(snapshot(fixture.target),fixture.before)
  assert.equal(fixture.calls.restart,2)
  fixture.assertPrivateUntouched()
})

test('缺失必要旧文件或新增路径已有未知内容时拒绝，不擅自重建或覆盖',async t=>{
  const missing=setup(t)
  fs.unlinkSync(path.join(missing.target,'server/src/example.js'))
  const before=snapshot(missing.root)
  await assert.rejects(missing.install(),/必要旧代码缺失/)
  assert.deepEqual(snapshot(missing.root),before)
  const occupied=setup(t)
  write(occupied.target,'utils/new-shared.js',"module.exports = 'another local feature';\n")
  const occupiedBefore=snapshot(occupied.root)
  await assert.rejects(occupied.install(),/未知已安装版本/)
  assert.deepEqual(snapshot(occupied.root),occupiedBefore)
})

test('包内篡改、额外.env及清单越界路径均在写入之前拒绝',async t=>{
  const corrupt=setup(t)
  write(corrupt.delivery,'server/src/example.js','syntax valid but not the reviewed payload\n')
  const before=snapshot(corrupt.root)
  await assert.rejects(corrupt.install(),/代码校验失败/)
  assert.deepEqual(snapshot(corrupt.root),before)
  const extra=setup(t)
  write(extra.delivery,'.env','MUST_NOT_BE_READ=fixture\n')
  const extraBefore=snapshot(extra.root)
  await assert.rejects(extra.install(),/清单之外/)
  assert.deepEqual(snapshot(extra.root),extraBefore)
  const escape=setup(t)
  escape.manifest.files[0].path='../config/server.env'
  write(escape.delivery,'maintenance-manifest.json',JSON.stringify(escape.manifest))
  const escapedBefore=snapshot(escape.root)
  await assert.rejects(escape.install(),/无效路径/)
  assert.deepEqual(snapshot(escape.root),escapedBefore)
})

test('维护安装器拒绝无效fixture标记和CLI路径覆盖，避免测试钩子作用到生产',async t=>{
  const fixture=setup(t)
  fs.writeFileSync(path.join(fixture.root,'.today-eat-maintenance-fixture'),'not-a-fixture')
  const before=snapshot(fixture.root)
  await assert.rejects(fixture.install(),/隔离测试标记/)
  assert.deepEqual(snapshot(fixture.root),before)
  const run=spawnSync(process.execPath,[path.join(fixture.delivery,'install-maintenance-update.mjs'),'--fixture=/opt/today-eat'],{encoding:'utf8'})
  assert.equal(run.status,1)
  assert.match(run.stderr,/不接受路径覆盖或测试参数/)
})

test('清单仅允许明确历史代码hash与新版，历史版本的CRLF可识别',async t=>{
  const fixture=setup(t)
  const file=fixture.manifest.files.find(entry=>entry.path==='server/src/example.js')
  assert.equal(file.allowedInstalled.length,2)
  assert.equal(file.allowMissing,false)
  write(fixture.target,'server/src/example.js',fixture.existing.get('server/src/example.js').replace(/\n/g,'\r\n'))
  await fixture.install()
  assert.equal(fs.readFileSync(path.join(fixture.target,'server/src/example.js'),'utf8'),fixture.contents.get('server/src/example.js'))
})

test('维护源码选择递归纳入运行与审计脚本utils，只带精确公开参考，不读取或收集数据库',t=>{
  const fixture=setup(t), source=path.join(fixture.root,'source-tree')
  write(source,'server/src/entry.js',"const dependency = '../../utils/runtime-only.js';\n")
  write(source,'server/public/index.html','<!doctype html><title>fixture</title>')
  write(source,'server/package.json','{"type":"module"}')
  write(source,'deploy/nginx/admin.darianhome.cn.conf.example','# unused fixture deployment config')
  for(const filename of ['install-runtime.sh','install-service.sh','enable-miniapp-api.sh','configure-wechat-login.sh','today-eat-admin.service','README.md']) write(source,'deploy/ubuntu/'+filename,'fixture source selection only')
  for(const filename of publicReferenceFiles) write(source,filename,'{"public":"fixture"}')
  for(const name of auditScripts) write(source,'server/scripts/'+name,name==='verify-nutrition-ai.js'?"const dependency = '../../utils/script-only.js';\n":'export const fixture=true;\n')
  write(source,'utils/runtime-only.js','module.exports = true;\n')
  write(source,'utils/script-only.js',"module.exports = require('./script-transitive.js');\n")
  write(source,'utils/script-transitive.js','module.exports = true;\n')
  write(source,'utils/unused.js','module.exports = false;\n')
  // These are deliberately not SQLite/JSON: reading them as deployment data
  // or invoking the snapshot builder would fail rather than silently pass.
  write(source,'server/data/recipes.db','NOT_A_DATABASE_DO_NOT_OPEN')
  write(source,'server/.env','NOT_A_CONFIGURATION_DO_NOT_READ')
  write(source,'server/catalog/nutrition-reference/drafts.json','PRIVATE_FIXTURE_NOT_JSON')
  const selected=maintenanceSourceFiles(source).map(filename=>path.relative(source,filename).split(path.sep).join('/'))
  for(const filename of ['utils/runtime-only.js','utils/script-only.js','utils/script-transitive.js',...publicReferenceFiles,...auditScripts.map(name=>'server/scripts/'+name)]) assert.ok(selected.includes(filename),filename)
  assert.ok(!selected.includes('utils/unused.js'))
  assert.ok(!selected.some(filename=>/\.env|\.db|drafts\.json|deploy\/|package\.json/.test(filename)))
})

test('维护历史版本取自固定发布ZIP与Git，包含9字符口令补丁和微信错误诊断',()=>{
  const root=path.resolve(fileURLToPath(new URL('..',import.meta.url)))
  const wanted=['server/src/auth.js','server/public/index.html','server/src/wechat.js','server/scripts/evaluate.js']
  const history=knownDeploymentSources(root,wanted)
  assert.equal(history.provenance.filter(item=>item.archive).length,5)
  assert.ok(history.provenance.some(item=>item.archive==='maintenance-deepseek-20261025.zip'))
  assert.ok(history.firstRelease.has('server/src/auth.js'))
  assert.ok(!history.firstRelease.has('server/scripts/evaluate.js'))
  assert.ok(history.known.get('server/src/auth.js').some(source=>source.includes('configuredToken.length < 9)') && source.includes('至少9个字符')))
  assert.ok(history.known.get('server/public/index.html').some(source=>source.includes('minlength="9"')))
  assert.ok(history.known.get('server/src/wechat.js').some(source=>source.includes('40125') && source.includes('微信错误码')))
  for(const filename of wanted) assert.ok(history.known.get(filename).length>0,filename)
})

test('服务最初已异常或预检查后代码被其他操作改变时停止，不覆盖后来的内容',async t=>{
  const unhealthy=setup(t,{health:()=>({ok:true})})
  const before=snapshot(unhealthy.target)
  await assert.rejects(unhealthy.install(),/原服务健康/)
  assert.deepEqual(snapshot(unhealthy.target),before)
  assert.equal(unhealthy.calls.restart,0)
  let changed
  const race=setup(t,{health:()=>{write(changed,'server/src/example.js',"export const revision='external-change';\n");return {...baseline}}})
  changed=race.target
  await assert.rejects(race.install(),/更新期间文件已由其他操作改变/)
  assert.equal(fs.readFileSync(path.join(race.target,'server/src/example.js'),'utf8'),"export const revision='external-change';\n")
  assert.equal(race.calls.restart,0)
  assert.ok(!fs.readdirSync(race.root).some(name=>name.startsWith('maintenance-code-backup-')))
  race.assertPrivateUntouched()
})

test('最终维护ZIP可从保留v2加9字符/分页/微信诊断的部署状态升级，源码完整且仍不接触配置数据库',async t=>{
  const fixture=setup(t), root=path.resolve(fileURLToPath(new URL('..',import.meta.url)))
  const archive=path.join(root,'output/deploy/maintenance-readiness-20261025.zip')
  assert.ok(fs.existsSync(archive),'Run the maintenance builder after sources and public references are finalized')
  const tar=process.platform==='win32'?'tar.exe':'tar'
  const command=(args)=>{
    const result=spawnSync(tar,args,{encoding:'utf8',windowsHide:true,maxBuffer:8*1024*1024})
    assert.equal(result.status,0,result.stderr)
    return result.stdout
  }
  const packageDirectory=path.join(fixture.root,'actual-package'), target=path.join(fixture.root,'app')
  fs.mkdirSync(packageDirectory)
  command(['-xf',archive,'-C',packageDirectory])
  const manifest=JSON.parse(fs.readFileSync(path.join(packageDirectory,'maintenance-manifest.json'),'utf8'))
  // Clear only this known isolated fixture's dummy code, then reconstruct code
  // entries individually. Never extract the baseline's bundled database.
  assert.equal(path.dirname(fs.realpathSync(target)),fs.realpathSync(fixture.root))
  assert.equal(path.basename(target),'app')
  fs.rmSync(target,{recursive:true})
  fs.mkdirSync(target)
  const original=path.join(root,'output/deploy/today-eat-admin-20261022-v2.zip')
  for(const file of manifest.files){
    assert.ok(!/\.env|\.db|\.sqlite|backups?\//i.test(file.path),file.path)
    assert.equal(hash(fs.readFileSync(path.join(packageDirectory,...file.path.split('/')))),file.sha256)
    assert.equal(hash(fs.readFileSync(path.join(root,...file.path.split('/')))),file.sha256,'Final bundle must match current source: '+file.path)
    if(!file.allowMissing) write(target,file.path,command(['-xOf',original,file.path]))
  }
  assert.deepEqual(manifest.files.filter(file=>file.path.startsWith('server/catalog/')).map(file=>file.path).sort(),[...publicReferenceFiles].sort())
  assert.equal(JSON.parse(fs.readFileSync(path.join(packageDirectory,'server/catalog/nutrition-reference/references.json'),'utf8')).items.length,18)
  const history=knownDeploymentSources(root,['server/src/auth.js','server/src/wechat.js'])
  write(target,'server/src/auth.js',history.known.get('server/src/auth.js').find(source=>source.includes('configuredToken.length < 9)')))
  write(target,'server/src/wechat.js',history.known.get('server/src/wechat.js').find(source=>source.includes('微信错误码')))
  for(const name of ['index.html','app.js','theme.css']) write(target,'server/public/'+name,command(['-xOf',path.join(root,'output/deploy/admin-recipe-split-20261023.zip'),'public/'+name]))
  let restarts=0
  const operations={isActive:async()=>{},restart:async()=>{restarts++},health:async()=>({...baseline}),adminStatus:async()=>401,sleep:async()=>{}}
  const result=await installMaintenanceUpdate({packageDirectory,fixture:{root:fixture.root,operations}})
  assert.equal(result.status,'updated')
  assert.ok(result.changedFiles>0)
  assert.equal(restarts,1)
  for(const file of manifest.files) assert.equal(hash(fs.readFileSync(path.join(target,...file.path.split('/')),'utf8').replace(/\r\n/g,'\n')),file.normalizedSha256,file.path)
  fixture.assertPrivateUntouched()
  assert.equal(hash(fs.readFileSync(path.join(packageDirectory,'install-maintenance-update.mjs'))),hash(fs.readFileSync(new URL('./ubuntu/install-maintenance-update.mjs',import.meta.url))))
})

test('维护构建使用唯一新版名称，拒绝复用已交付文件名或覆盖既有包且不留下暂存目录',t=>{
  const fixture=setup(t)
  assert.throws(()=>buildMaintenanceUpdate({root:fixture.root,archiveName:'maintenance-deepseek-20261025.zip'}),/new, unique/)
  const outputDirectory=path.join(fixture.root,'output')
  write(outputDirectory,'already-delivered.zip','ISOLATED DELIVERED ARCHIVE SENTINEL')
  const before=snapshot(fixture.root)
  assert.throws(()=>buildMaintenanceUpdate({root:fixture.root,outputDirectory,archiveName:'already-delivered.zip'}),/do not overwrite/)
  assert.deepEqual(snapshot(fixture.root),before)
})

test('最终维护ZIP也可从已交付DeepSeek维护包升级，保留已启用模型的健康状态',async t=>{
  const fixture=setup(t), root=path.resolve(fileURLToPath(new URL('..',import.meta.url)))
  const archive=path.join(root,'output/deploy/maintenance-readiness-20261025.zip')
  assert.ok(fs.existsSync(archive),'Run the final readiness maintenance builder first')
  const tar=process.platform==='win32'?'tar.exe':'tar'
  const command=args=>{
    const result=spawnSync(tar,args,{encoding:'utf8',windowsHide:true,maxBuffer:8*1024*1024})
    assert.equal(result.status,0,result.stderr)
    return result.stdout
  }
  const packageDirectory=path.join(fixture.root,'readiness-package'), target=path.join(fixture.root,'app')
  fs.mkdirSync(packageDirectory)
  command(['-xf',archive,'-C',packageDirectory])
  assert.equal(path.dirname(fs.realpathSync(target)),fs.realpathSync(fixture.root))
  assert.equal(path.basename(target),'app')
  fs.rmSync(target,{recursive:true});fs.mkdirSync(target)
  const deployed=path.join(root,'output/deploy/maintenance-deepseek-20261025.zip')
  const installedManifest=JSON.parse(command(['-xOf',deployed,'maintenance-manifest.json']))
  for(const file of installedManifest.files) write(target,file.path,command(['-xOf',deployed,file.path]))
  let restarts=0
  const operations={isActive:async()=>{},restart:async()=>{restarts++},health:async()=>({...baseline,modelConfigured:true}),adminStatus:async()=>401,sleep:async()=>{}}
  const result=await installMaintenanceUpdate({packageDirectory,fixture:{root:fixture.root,operations}})
  assert.equal(result.status,'updated')
  assert.ok(result.changedFiles>0)
  assert.equal(restarts,1)
  const manifest=JSON.parse(fs.readFileSync(path.join(packageDirectory,'maintenance-manifest.json'),'utf8'))
  assert.equal(manifest.id,'maintenance-readiness-20261025')
  assert.ok(manifest.provenance.some(item=>item.archive==='maintenance-deepseek-20261025.zip'))
  for(const file of manifest.files) assert.equal(hash(fs.readFileSync(path.join(target,...file.path.split('/')),'utf8').replace(/\r\n/g,'\n')),file.normalizedSha256,file.path)
  fixture.assertPrivateUntouched()
})
