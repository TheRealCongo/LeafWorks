import type { PressApi } from '../shared/api'

declare global {
  interface Window {
    press: PressApi
  }
}

export {}
