// The release notes and the welcome tour, read from CHANGELOG.md and WELCOME.md at the project root when the
// interface is built, so the text on screen is always the text in those files.
import { parseChangelog, parseWelcome } from '@shared/changelog'
import changelogText from '../../CHANGELOG.md?raw'
import welcomeText from '../../WELCOME.md?raw'

export const CHANGELOG = parseChangelog(changelogText)
export const TOUR = parseWelcome(welcomeText)
