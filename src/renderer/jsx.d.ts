// Ported from RoadWorks src/renderer/jsx.d.ts (2.1.0): the global JSX namespace React 19's types no longer declare.
import type { JSX as ReactJSX } from 'react'

declare global {
  namespace JSX {
    type Element = ReactJSX.Element
    type IntrinsicElements = ReactJSX.IntrinsicElements
    type ElementChildrenAttribute = ReactJSX.ElementChildrenAttribute
  }
}

export {}
