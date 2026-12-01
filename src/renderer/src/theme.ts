/** Theme plumbing: one source of truth for <html data-theme> across every window. */

type ThemeSetting = 'dark' | 'light' | 'system'

const media = window.matchMedia('(prefers-color-scheme: dark)')

export function resolveTheme(theme: ThemeSetting): 'dark' | 'light' {
  if (theme === 'system') return media.matches ? 'dark' : 'light'
  return theme
}

export function applyTheme(theme: ThemeSetting): void {
  const resolved = resolveTheme(theme)
  const root = document.documentElement
  root.dataset.theme = resolved
  root.style.colorScheme = resolved
}

/**
 * A soft light that follows the pointer across the glass. One passive listener
 * and one composited layer — cheap enough to keep on every window.
 */
function mountGlassGlow(): void {
  // Only on roomy windows. A 460px bloom over a 440px popover would wash the
  // text out; those windows already carry their own ambient glow.
  if (window.innerWidth < 700) return
  if (document.querySelector('.glass-glow')) return
  const glow = document.createElement('div')
  glow.className = 'glass-glow'
  glow.setAttribute('aria-hidden', 'true')
  document.body.appendChild(glow)

  let queued = 0
  let lastX = 0
  let lastY = 0
  window.addEventListener(
    'pointermove',
    (event) => {
      lastX = event.clientX
      lastY = event.clientY
      if (queued) return
      queued = requestAnimationFrame(() => {
        glow.style.setProperty('--gx', `${lastX}px`)
        glow.style.setProperty('--gy', `${lastY}px`)
        glow.style.opacity = '1'
        queued = 0
      })
    },
    { passive: true }
  )
  document.addEventListener('pointerleave', () => {
    glow.style.opacity = '0'
  })
}

/**
 * Apply the saved theme now, then keep it in sync with config edits and
 * system appearance changes. Safe to call before React mounts.
 */
export async function initTheme(options: { glow?: boolean } = {}): Promise<void> {
  // Paint with the system preference first so there is no wrong-colour flash.
  applyTheme('system')
  // The two opaque translation windows opt out: a translucent cursor bloom
  // would reintroduce exactly the see-through look they must avoid.
  if (options.glow !== false) mountGlassGlow()
  if (!window.hts) return
  let current: ThemeSetting = 'system'

  window.hts.onConfigChanged((next) => {
    current = next.appearance.theme
    applyTheme(current)
  })
  media.addEventListener('change', () => {
    if (current === 'system') applyTheme('system')
  })

  try {
    const config = await window.hts.getConfig()
    current = config.appearance.theme
    applyTheme(current)
  } catch {
    /* config unavailable (e.g. plain browser preview) — keep system default */
  }
}
