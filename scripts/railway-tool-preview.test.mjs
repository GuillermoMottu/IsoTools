import assert from 'node:assert/strict'
import test from 'node:test'
import { deploymentForHealth, validatePlan } from './railway-tool-preview.mjs'
import cpa, { partial as cpaName } from '../.railway/cpa/railway.ts'
import tpp, { partial as tppName } from '../.railway/tpp/railway.ts'

const context = { projectId: 'project', projectName: 'fixture', environmentId: 'environment' }
const volume = { name: 'fixture-data', region: 'fixture-region', sizeMB: 512, mountPath: '/data' }

test('monitors the service instance if the IaC deployment ID is unavailable', () => {
  const latestDeployment = { id: 'live', status: 'SUCCESS' }
  const rolling = { id: 'rolling', status: 'DEPLOYING' }
  const instance = { latestDeployment, activeDeployments: [rolling] }
  assert.equal(deploymentForHealth(instance, 'rolling'), rolling)
  assert.equal(deploymentForHealth(instance, 'unlisted-iac-id'), latestDeployment)
})

for (const [define, name, toolId] of [[cpa, cpaName, 'compare_planned_vs_actual'], [tpp, tppName, 'track_project_progress']]) {
  test(`${toolId} declares just its service and existing storage`, () => {
    const target = { ...context, serviceName: name, volume }
    const previousTarget = process.env.TOOL_RAILWAY_TARGET
    process.env.TOOL_RAILWAY_TARGET = JSON.stringify(target)
    try {
      const desiredGraph = define(context)
      assert.equal(desiredGraph.variables.managed, false)
      assert.throws(() => define({ ...context, environmentId: 'other' }))
      const plan = { ok: true, currentEnvironment: { environmentId: context.environmentId }, desiredGraph }
      const update = {
        kind: 'resource.update', address: `service.${name}`, field: 'build', severity: 'safe',
        before: { buildEnvironment: 'V3' }, after: { builder: 'DOCKERFILE', dockerfilePath: `Docker/${toolId}.Dockerfile` }
      }
      const saved = {
        kind: 'railway.config.plan', environmentId: context.environmentId, destructive: false,
        changeSet: { partial: name, declared: [`service.${name}`, `volume.${volume.name}`], changes: [update] }
      }
      assert.equal(validatePlan(plan, saved, target, toolId), 1)
      assert.throws(() => validatePlan(plan, saved, { ...target, volume: { ...volume, sizeMB: 1024 } }, toolId))
      for (const unrelated of [
        { ...update, kind: 'resource.delete' },
        { ...update, address: 'service.another-tool' },
        { ...update, address: `volume.${volume.name}` },
        { ...update, severity: 'destructive' },
        { ...update, field: 'deploy', before: { numReplicas: 2 }, after: { numReplicas: 1 } },
        { ...update, field: 'deploy', before: { multiRegionConfig: { east: { numReplicas: 1 } } }, after: { multiRegionConfig: { west: { numReplicas: 1 } } } }
      ]) {
        const unsafe = { ...saved, changeSet: { ...saved.changeSet, changes: [unrelated] } }
        assert.throws(() => validatePlan(plan, unsafe, target, toolId))
      }
    } finally {
      if (previousTarget === undefined) delete process.env.TOOL_RAILWAY_TARGET
      else process.env.TOOL_RAILWAY_TARGET = previousTarget
    }
  })
}
