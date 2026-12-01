/// <reference types="vite/client" />
import type { HtsApi } from '@shared/api'

declare global {
  interface Window {
    hts: HtsApi
  }
}

export {}
