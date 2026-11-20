// Writing kits (docs/spec/kits.md): load and check a kit folder, make a document from the answers, show an example.
export { assemble, exampleName, exampleSection, startFrom, typeOf } from './assemble'
export { checkKit, loadKit } from './load'
export { sectionUnder, styleOf, withKitKey, withStyleDefault, withUnitRelease, withoutSourceNote } from './text'
export { KitError, NUMBER_MODES, PART_KINDS, describeProblem } from './types'
export type { Answers, Kit, KitFiles, KitPart, KitProblem, KitType, NumberMode, PartExample, PartKind } from './types'
