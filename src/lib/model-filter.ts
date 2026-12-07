export type ModelFilterItem = {
  id: string
  name: string
  providerId?: string
}

/** Same encoding the model `<select>` options use. */
export function modelOptionValue(model: ModelFilterItem): string {
  return `${model.providerId ?? 'openrouter'}\n${model.id}`
}

/** Show a filter box once the list is long enough that a native select is hard to scan. */
export const MODEL_FILTER_MIN = 8

export type FilteredModels<T> = {
  items: T[]
  /** True when the current selection was kept even though it did not match. */
  forced: boolean
}

/**
 * Case-insensitive filter over name, id, and provider.
 * An empty query returns every option. The current selection stays in the
 * list so the `<select>` value does not get cleared mid-search.
 */
export function filterModelOptions<T extends ModelFilterItem>(
  options: readonly T[],
  query: string,
  keepValue?: string,
  valueOf: (model: T) => string = modelOptionValue,
): FilteredModels<T> {
  const q = query.trim().toLowerCase()
  if (!q) return { items: [...options], forced: false }
  const matches = options.filter((model) =>
    `${model.name}\n${model.id}\n${model.providerId ?? ''}`
      .toLowerCase()
      .includes(q),
  )
  if (!keepValue || matches.some((model) => valueOf(model) === keepValue)) {
    return { items: matches, forced: false }
  }
  const current = options.find((model) => valueOf(model) === keepValue)
  if (!current) return { items: matches, forced: false }
  return { items: [current, ...matches], forced: true }
}
