/**
 * Is the chosen model missing from the picker only because its server's list is
 * not there (still loading, or Ollama is off)? Then it is not gone, and must not
 * be replaced: opening AI Providers used to save the first cloud model over a
 * chosen Ollama model before the local list had arrived.
 *
 * @param {string} modelId
 * @param {ReadonlyArray<{ prefix: string, on: boolean, models: readonly string[] }>} servers `on`: set up and not switched off
 * @returns {boolean}
 */
export function onlyItsListIsMissing(modelId, servers) {
  return servers.some(({ prefix, on, models }) => on && models.length === 0 && modelId.startsWith(prefix));
}
