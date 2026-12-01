/**
 * Minimal stage timer used to answer one question: "why is selection
 * translation slow?"
 *
 * Every run logs a single line with per-stage deltas, so the numbers can be
 * read without a profiler:
 *
 *   [hts] timing selection: select=42ms show=1ms translate=680ms total=723ms
 *
 * Deliberately dependency-free and allocation-light: it is on the hot path of
 * a shortcut that should feel instant.
 */

export interface Timer {
  /** Close the current stage and start the next one. */
  mark(name: string): void
  /** Log the accumulated stages once. Safe to call twice (second is a no-op). */
  finish(extra?: string): void
}

export function createTimer(label: string): Timer {
  const start = performance.now()
  let last = start
  let done = false
  const parts: string[] = []

  return {
    mark(name: string): void {
      if (done) return
      const now = performance.now()
      parts.push(`${name}=${Math.round(now - last)}ms`)
      last = now
    },
    finish(extra?: string): void {
      if (done) return
      done = true
      const total = Math.round(performance.now() - start)
      console.log(
        `[hts] timing ${label}: ${parts.join(' ')}${parts.length ? ' ' : ''}total=${total}ms${
          extra ? ` ${extra}` : ''
        }`
      )
    }
  }
}
