/** @type {<K extends string, V>(from: Record<K, unknown>, fn: (name: K) => V) => Record<string, V>} */
export const pick = (from, fn) => Object.fromEntries(Object.keys(from).map(name => [name, fn(/** @type {any} */ (name))]))
