import type { ComponentPropsWithoutRef, ReactElement } from 'react'

export type SelectVariant = 'field' | 'panel' | 'capture'

/**
 * A native <select> whose chevron is drawn on a wrapper pseudo-element.
 *
 * Chromium paints the native dropdown popup with the <select>'s own
 * background-image. An arrow set via `background-image` on the select is
 * therefore tiled into every <option> as soon as the list is opened, which
 * is what broke all language pickers. Keeping the chevron outside the select
 * (.select-wrap::after) makes it impossible for it to leak into the popup,
 * on both macOS and Windows, dark and light theme.
 */
export function Select({
  variant = 'field',
  className,
  children,
  ...rest
}: ComponentPropsWithoutRef<'select'> & { variant?: SelectVariant }): ReactElement {
  return (
    <div className={`select-wrap select-wrap--${variant}`}>
      <select className={className} {...rest}>
        {children}
      </select>
    </div>
  )
}
