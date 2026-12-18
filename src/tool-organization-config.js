export function organizationSettings (env) {
  return {
    resource: setting(env, ['LOGTO_API_RESOURCE', 'LOGTO_TOOL_RESOURCE', 'LOGTO_AUDIENCE']),
    database: setting(env, ['TOOL_DATABASE_URL', 'DATABASE_URL'])
  }
}

function setting (env, names) {
  const name = names.find(key => Object.hasOwn(env, key) && (env[key] === null || (typeof env[key] === 'string' && env[key].trim())))
  return name ? { name, value: env[name]?.trim() ?? null } : null
}
