export function* plugins(rows) {
  if (!Array.isArray(rows)) return
  for (const row of rows) {
    if (typeof row?.name === 'string') yield row.name
    yield* plugins(row?.insert)
    yield* plugins(row?.config?.plugins)
    if (row?.group || row?.name === 'cordis:group' || row?.name === '@deepseek-ai/cordis-plugin-group') {
      yield* plugins(row.config)
    }
    if (row?.name === 'cordis:include' || row?.name === '@deepseek-ai/cordis-plugin-include') {
      yield* plugins(row.config?.initial)
      yield* plugins(row.config?.patches)
    }
  }
}
