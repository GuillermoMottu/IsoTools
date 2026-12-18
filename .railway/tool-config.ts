import { defineRailway, project, service, volume } from 'railway/iac'

export function toolConfig (serviceName: string, dockerfilePath: string) {
  return defineRailway(({ projectName, projectId, environmentId }) => {
    // The preview passes only the target's live storage binding to the evaluator.
    const target = JSON.parse(process.env.TOOL_RAILWAY_TARGET || 'null')
    if (target?.serviceName !== serviceName || target.projectId !== projectId || target.environmentId !== environmentId) {
      throw new Error('Missing verified Railway target for this tool')
    }

    const { name, region, sizeMB, mountPath } = target.volume
    const storage = volume(name, { region, sizeMB })
    const tool = service(serviceName, {
      build: { builder: 'DOCKERFILE', dockerfilePath },
      start: 'node src/tool-server.js',
      healthcheck: '/health',
      healthcheckTimeout: 30,
      deploy: { numReplicas: 1, restartPolicyType: 'ON_FAILURE' },
      volumeMounts: { [mountPath]: storage }
    })
    return project(projectName || target.projectName, {
      variables: { managed: false },
      resources: [tool, storage]
    })
  })
}
