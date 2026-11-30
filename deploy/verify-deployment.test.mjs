import test from 'node:test'
import assert from 'node:assert/strict'
import { collectDeploymentAcceptance } from './ubuntu/verify-deployment.mjs'

function operations() {
  const summary = { total: 2, nutritionUsable: 1, nutritionReviewed: 0, allergenReviewNeeded: 2, needsHumanReview: 2 }
  return {
    health: () => ({ ok: true, modelConfigured: true, authMode: 'wechat', loginReady: true, demoData: false, recipeCount: 2 }),
    adminStatus: () => 401, userStatus: () => 401,
    readiness: () => ({ summary, enabledSummary: summary, items: [{ privateFixture: 'not-exported' }] }),
    evaluate: () => ({ dataSource: 'REAL_BEHAVIORS', eligibleUsers: 0,
      dataScope: { identityType: 'wechat', appId: 'wx2906ad82d28162e7', includesDemoUsers: false, includesLegacyGuests: false } }),
    assistantModel: () => true, nutritionModel: () => true
  }
}
test('验收自动检查通过也不宣称真机或研究完成；零样本明确不足且不输出逐道记录', async () => {
  const report = await collectDeploymentAcceptance(operations())
  assert.equal(report.automatedChecksPassed, true)
  assert.equal(report.fullAcceptanceComplete, false)
  assert.equal(report.checks.evaluation.status, 'insufficient_eligible_users')
  assert.equal(report.pending.length, 4)
  assert.equal(JSON.stringify(report).includes('not-exported'), false)
  assert.equal(report.checks.anonymousAssistantModel.calls + report.checks.anonymousNutritionModel.calls, 5)
})
test('服务未就绪不产生任何模型调用，但仍运行只读资料与评估检查', async () => {
  const ops = operations()
  ops.health = () => ({ ok: true, modelConfigured: false })
  let calls = 0
  ops.assistantModel = ops.nutritionModel = () => { calls++; return true }
  const report = await collectDeploymentAcceptance(ops)
  assert.equal(calls, 0)
  assert.equal(report.automatedChecksPassed, false)
  assert.equal(report.checks.recipeReadiness.passed, true)
  assert.equal(report.checks.anonymousAssistantModel.skipped, true)
})
test('匿名管理或用户接口开放、混入其他AppID和模拟评估均导致失败', async () => {
  for (const field of ['adminStatus', 'userStatus', 'evaluate']) {
    const ops = operations()
    ops[field] = () => field === 'evaluate' ? { dataSource: 'SYNTHETIC_DEMO_NOT_RESEARCH_EVIDENCE', eligibleUsers: 9, dataScope: { appId: 'wx0000000000000000' } } : 200
    const report = await collectDeploymentAcceptance(ops)
    assert.equal(report.checks[field === 'evaluate' ? 'evaluation' : field === 'adminStatus' ? 'anonymousAdminDenied' : 'anonymousUserDenied'].passed, false)
    assert.equal(report.automatedChecksPassed, false)
  }
})
test('模型回退或底层错误只报告失败，不导出错误正文与密钥', async () => {
  const ops = operations()
  ops.assistantModel = () => false
  ops.nutritionModel = () => { throw new Error('fixture-only-private-key') }
  ops.readiness = () => { throw new Error('fixture-only-private-record') }
  const report = await collectDeploymentAcceptance(ops)
  assert.equal(report.automatedChecksPassed, false)
  assert.equal(report.checks.anonymousAssistantModel.passed, false)
  assert.equal(report.checks.anonymousNutritionModel.passed, false)
  assert.equal(JSON.stringify(report).includes('fixture-only-private'), false)
})
