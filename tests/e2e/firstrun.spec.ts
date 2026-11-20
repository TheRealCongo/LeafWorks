/**
 * The first run: the welcome tour, then the questions (name and color, the sample guide), shown once; What's new
 * after an update, shown once per version; both again from the palette; and Settings > General. Test runs keep these
 * screens away unless PRESS_SHOW_WELCOME=1, and use their own settings folder and work folder, never the real
 * Documents\LeafWorks.
 */
import { existsSync, readFileSync, statSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { parseChangelog, parseWelcome } from '../../src/shared/changelog'
import { PROFILE_COLORS } from '../../src/shared/settings'
import { ROOT } from './docs'
import { closeLikeUser, launch, settingsSaved, tmpDir, type Launched } from './helpers'

const VERSION = (JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8')) as { version: string }).version
const TOUR = parseWelcome(readFileSync(join(__dirname, '../../WELCOME.md'), 'utf8'))
const CHANGELOG = parseChangelog(readFileSync(join(__dirname, '../../CHANGELOG.md'), 'utf8'))
/** The sample guide LeafWorks ships (resources/sample), which the first run copies into the work folder. */
const GUIDE_NAME = 'LeafWorks Sample Guide.md'
const SAMPLE = join(ROOT, 'resources', 'sample', GUIDE_NAME)

let launched: Launched | null = null
test.afterEach(async () => {
  if (launched) await launched.app.close().catch(() => {})
  launched = null
})

// This PC's real Documents\LeafWorks must stay as it is.
const REAL = join(homedir(), 'Documents', 'LeafWorks')
const realState = (): string => (existsSync(REAL) ? String(statSync(REAL).mtimeMs) : 'absent')
let realBefore = ''
test.beforeAll(() => {
  realBefore = realState()
})
test.afterAll(() => {
  expect(realState()).toBe(realBefore)
})

const FIRST = { PRESS_SHOW_WELCOME: '1' }

async function start(userData?: string, env: Record<string, string> = {}): Promise<{ page: Page; work: string }> {
  const work = env['PRESS_WORK_FOLDER'] ?? tmpDir('press-e2e-work-')
  launched = await launch(userData, { env: { PRESS_WORK_FOLDER: work, ...env } })
  return { page: launched.page, work }
}

const saved = async (page: Page, userData: string): Promise<any> => {
  await settingsSaved(page)
  return JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8'))
}
const docNames = (page: Page): Promise<string[]> => page.evaluate(() => (globalThis as any).__press.store.docs.getState().docs.map((d: { name: string }) => d.name))
const docPaths = (page: Page): Promise<(string | null)[]> => page.evaluate(() => (globalThis as any).__press.store.docs.getState().docs.map((d: { path: string | null }) => d.path))

const tour = (page: Page): Locator => page.locator('.popup.tour')
const setup = (page: Page): Locator => page.locator('.popup.firstrun')
const whatsNew = (page: Page): Locator => page.locator('.popup.whatsnew')

test('without PRESS_SHOW_WELCOME a clean profile shows nothing (the default for every other spec)', async () => {
  const { page } = await start()
  await expect(page.locator('#app')).toBeVisible()
  await page.waitForTimeout(400)
  await expect(page.locator('.popup')).toHaveCount(0)
})

test('a clean profile shows the tour first, page by page, with Back and Skip', async () => {
  const { page } = await start(undefined, FIRST)
  expect(TOUR.length).toBeGreaterThanOrEqual(4)
  await expect(tour(page)).toBeVisible()
  await expect(tour(page).locator('.pane-head .title')).toHaveText('Welcome to LeafWorks')
  await expect(tour(page).locator('.pane-head .title')).toHaveCSS('text-transform', 'none')
  await expect(tour(page).locator('[data-tour-step]')).toHaveText(`1 of ${TOUR.length}`)
  await expect(tour(page).locator('[data-tour-heading]')).toHaveText(TOUR[0].heading)
  await expect(tour(page).locator('[data-tour="back"]')).toHaveCount(0)
  await expect(setup(page)).toHaveCount(0)
  await tour(page).locator('[data-tour="next"]').click()
  await expect(tour(page).locator('[data-tour-step]')).toHaveText(`2 of ${TOUR.length}`)
  await expect(tour(page).locator('[data-tour-heading]')).toHaveText(TOUR[1].heading)
  await tour(page).locator('[data-tour="back"]').click()
  await expect(tour(page).locator('[data-tour-step]')).toHaveText(`1 of ${TOUR.length}`)
  // Not recorded until the first run is over.
  expect((await saved(page, launched!.userData)).welcomeSeen).toBe('')
  await tour(page).locator('[data-tour="skip"]').click()
  await expect(tour(page)).toHaveCount(0)
  await expect(setup(page)).toBeVisible()
})

test('the whole tour ends in Get started, and Escape skips it', async () => {
  const { page } = await start(undefined, FIRST)
  for (let i = 0; i < TOUR.length - 1; i++) {
    await expect(tour(page).locator('[data-tour="next"]')).toHaveText('Next')
    await tour(page).locator('[data-tour="next"]').click()
  }
  await expect(tour(page).locator('[data-tour-step]')).toHaveText(`${TOUR.length} of ${TOUR.length}`)
  await expect(tour(page).locator('[data-tour="next"]')).toHaveText('Get started')
  await tour(page).locator('[data-tour="next"]').click()
  await expect(setup(page)).toBeVisible()
})

test('Escape skips the tour, and Escape on the questions is Not now: the version is recorded', async () => {
  const { page } = await start(undefined, FIRST)
  await expect(tour(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(setup(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.popup')).toHaveCount(0)
  const s = await saved(page, launched!.userData)
  expect(s.welcomeSeen).toBe(VERSION)
  expect(await docNames(page)).toEqual([])
})

test('the sample guide opens from the first run, copied into <work folder>\\Sample, and the tour shows once', async () => {
  const userData = tmpDir('press-e2e-first-')
  const { page, work } = await start(userData, FIRST)
  await tour(page).locator('[data-tour="skip"]').click()
  await expect(setup(page)).toBeVisible()
  await expect(setup(page).locator('.pane-head .title')).toHaveText('Set up LeafWorks')
  // The name starts as the Windows user's; the work folder is shown.
  await expect(setup(page).locator('[data-profile-name]')).not.toHaveValue('')
  await expect(setup(page)).toContainText(work)
  await setup(page).locator('[data-profile-name]').fill('Sam Tester')
  await setup(page).locator(`[data-profile-color="${PROFILE_COLORS[2]}"]`).click()
  await expect(setup(page).locator(`[data-profile-color="${PROFILE_COLORS[2]}"]`)).toHaveAttribute('aria-checked', 'true')
  await setup(page).locator('[data-firstrun="sample"]').click()
  await expect(page.locator('.popup')).toHaveCount(0)

  // The guide is open, in Write, from the copy in the work folder.
  const copy = join(work, 'Sample', GUIDE_NAME)
  await expect.poll(() => docPaths(page)).toEqual([copy])
  await expect(page.locator('.pagetabs [data-page-tab="write"]')).toHaveClass(/lit/)
  await expect(page.locator('.doc-surface').first()).toBeVisible()
  expect(readFileSync(copy).equals(readFileSync(SAMPLE))).toBe(true)
  expect(existsSync(join(work, 'Sample', 'figures', 'leafworks.png'))).toBe(true)

  // The profile and the version are kept.
  const s = await saved(page, userData)
  expect(s.profile.name).toBe('Sam Tester')
  expect(s.profile.color).toBe(PROFILE_COLORS[2])
  expect(s.profile.clientId).toBeTruthy()
  expect(s.welcomeSeen).toBe(VERSION)

  // Nothing shows again.
  await closeLikeUser(launched!.app)
  launched = null
  const again = await start(userData, { ...FIRST, PRESS_WORK_FOLDER: work })
  await expect(again.page.locator('#app')).toBeVisible()
  await again.page.waitForTimeout(500)
  await expect(again.page.locator('.popup')).toHaveCount(0)
  expect((await saved(again.page, userData)).profile.name).toBe('Sam Tester')
})

test('opening the sample twice keeps the copy the user changed', async () => {
  const { page, work } = await start(undefined, FIRST)
  const copy = join(work, 'Sample', GUIDE_NAME)
  await page.evaluate(() => (globalThis as any).press.app.sampleGuide())
  writeFileSync(copy, '# Mine\n')
  const path = await page.evaluate(() => (globalThis as any).press.app.sampleGuide())
  expect(path).toBe(copy)
  expect(readFileSync(copy, 'utf8')).toBe('# Mine\n')
})

test('Open a document on the first run asks for a file and records the version', async () => {
  const userData = tmpDir('press-e2e-first-')
  const { page } = await start(userData, FIRST)
  const dir = tmpDir('press-e2e-pick-')
  const file = join(dir, 'Picked.md')
  writeFileSync(file, '---\ntitle: Picked\n---\n\n# Preface\n\nP-1. **Purpose.** Text.\n')
  await launched!.app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [f] })) as typeof dialog.showOpenDialog
  }, file)
  await tour(page).locator('[data-tour="skip"]').click()
  await setup(page).locator('[data-firstrun="open"]').click()
  await expect.poll(() => docNames(page)).toEqual(['Picked.md'])
  expect((await saved(page, userData)).welcomeSeen).toBe(VERSION)
})

test("after an update What's new shows this version's notes once", async () => {
  const userData = tmpDir('press-e2e-update-')
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ welcomeSeen: '0.0.9', profile: { clientId: 'c1', name: 'Pat', color: '#4ea3f2' } }))
  const { page, work } = await start(userData, FIRST)
  const entry = CHANGELOG.find((e) => e.version === VERSION)!
  await expect(whatsNew(page)).toBeVisible()
  await expect(tour(page)).toHaveCount(0)
  await expect(setup(page)).toHaveCount(0)
  await expect(whatsNew(page).locator('.pane-head .title')).toHaveText("What's new")
  await expect(whatsNew(page).locator(`[data-whatsnew-version="${VERSION}"]`)).toBeVisible()
  // The first bullet of the changelog is on screen, without its ** marks.
  const first = entry.body.split('\n').find((l) => l.startsWith('- '))!.slice(2).replace(/\*\*/g, '').slice(0, 40)
  await expect(whatsNew(page)).toContainText(first)
  await expect(whatsNew(page)).not.toContainText('**')
  expect((await saved(page, userData)).welcomeSeen).toBe('0.0.9')
  await whatsNew(page).locator('[data-whatsnew="close"]').click()
  await expect(page.locator('.popup')).toHaveCount(0)
  const s = await saved(page, userData)
  expect(s.welcomeSeen).toBe(VERSION)
  expect(s.profile.name).toBe('Pat')

  await closeLikeUser(launched!.app)
  launched = null
  const again = await start(userData, { ...FIRST, PRESS_WORK_FOLDER: work })
  await again.page.waitForTimeout(500)
  await expect(again.page.locator('.popup')).toHaveCount(0)
})

test('the tour and the notes open again from the palette without changing what was seen', async () => {
  const userData = tmpDir('press-e2e-palette-')
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ welcomeSeen: VERSION }))
  const { page } = await start(userData, FIRST)
  await expect(page.locator('#app')).toBeVisible()
  await expect(page.locator('.popup')).toHaveCount(0)

  await page.keyboard.press('Control+K')
  await page.keyboard.type('welcome')
  await expect(page.locator('.palette .item')).toHaveText(['Welcome tour'])
  await page.keyboard.press('Enter')
  await expect(tour(page)).toBeVisible()
  await expect(tour(page).locator('[data-tour="next"]')).toHaveText('Next')
  await page.keyboard.press('Escape')
  // Reopened from the palette it is just the tour: no questions after it.
  await expect(page.locator('.popup')).toHaveCount(0)

  await page.keyboard.press('Control+K')
  await page.keyboard.type('new')
  await expect(page.locator('.palette .item').filter({ hasText: "What's new" })).toHaveCount(1)
  await page.locator('.palette .item').filter({ hasText: "What's new" }).click()
  await expect(whatsNew(page)).toBeVisible()
  await expect(whatsNew(page).locator(`[data-whatsnew-version="${VERSION}"]`)).toBeVisible()
  await whatsNew(page).locator('[data-whatsnew="close"]').click()
  await expect(page.locator('.popup')).toHaveCount(0)
  expect((await saved(page, userData)).welcomeSeen).toBe(VERSION)
})

test('going back to an older build shows nothing and keeps the newer version recorded', async () => {
  const userData = tmpDir('press-e2e-older-')
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ welcomeSeen: '9.9.9' }))
  const { page } = await start(userData, FIRST)
  await expect(page.locator('#app')).toBeVisible()
  await page.waitForTimeout(400)
  await expect(page.locator('.popup')).toHaveCount(0)
  expect((await saved(page, userData)).welcomeSeen).toBe('9.9.9')
})

// ---------------------------------------------------------------- Settings > General

async function openGeneral(page: Page): Promise<Locator> {
  await page.locator('[data-gear]').click()
  await page.locator('[data-settings-tab="general"]').click()
  const tab = page.locator('[data-general]')
  await expect(tab).toBeVisible()
  return tab
}

test('Settings still opens on Appearance, with General after it', async () => {
  const { page } = await start()
  await page.locator('[data-gear]').click()
  await expect(page.locator('[data-settings-tab="appearance"]')).toHaveClass(/lit/)
  await expect(page.locator('[data-settings-tab="general"]')).toHaveText('General')
  const ids = await page.locator('[data-settings-tab]').evaluateAll((els) => els.map((e) => (e as any).dataset.settingsTab as string))
  expect(ids.indexOf('appearance')).toBeLessThan(ids.indexOf('general'))
})

test('General: the profile changes and is kept', async () => {
  const userData = tmpDir('press-e2e-general-')
  const { page, work } = await start(userData)
  const tab = await openGeneral(page)
  await tab.locator('[data-profile-name]').fill('Pat Q')
  await tab.locator(`[data-profile-color="${PROFILE_COLORS[5]}"]`).click()
  // An empty name is not kept.
  await tab.locator('[data-profile-name]').fill('')
  const s = await saved(page, userData)
  expect(s.profile.name).toBe('Pat Q')
  expect(s.profile.color).toBe(PROFILE_COLORS[5])
  await tab.locator('[data-profile-name]').blur()
  await expect(tab.locator('[data-profile-name]')).toHaveValue('Pat Q')
  // The work folder is shown, with no word about updates when BaseWorks did not install Press.
  await expect(tab.locator('[data-work-folder]')).toHaveText(work)
  await expect(tab).not.toContainText('BaseWorks')
  await expect(tab).not.toContainText(/update/i)
  await closeLikeUser(launched!.app)
  launched = null
  const again = await start(userData, { PRESS_WORK_FOLDER: work })
  const tab2 = await openGeneral(again.page)
  await expect(tab2.locator('[data-profile-name]')).toHaveValue('Pat Q')
  await expect(tab2.locator(`[data-profile-color="${PROFILE_COLORS[5]}"]`)).toHaveAttribute('aria-checked', 'true')
})

test('General: when BaseWorks installed LeafWorks the work folder is BaseWorks\'s and one line says it keeps LeafWorks up to date', async () => {
  const suiteWork = join(tmpDir('press-e2e-suitework-'), 'LeafWorks')
  const file = join(tmpDir('press-e2e-suitefile-'), 'LeafWorks.settings.json')
  // Written the way BaseWorks writes it, with a byte order mark.
  writeFileSync(file, `\uFEFF${JSON.stringify({ ManagedBy: 'BaseWorks', DataFolder: suiteWork, SuitePath: 'C:\\Works AppData\\BaseWorks\\BaseWorks.exe', ConnectorPath: 'C:\\x\\WorksConnector.exe' })}`)
  launched = await launch(undefined, { env: { PRESS_SUITE_SETTINGS: file } })
  const { page } = launched
  const tab = await openGeneral(page)
  await expect(tab.locator('[data-work-folder]')).toHaveText(suiteWork)
  await expect(tab.locator('[data-suite-managed]')).toHaveText('BaseWorks keeps LeafWorks up to date.')
  // Nothing else about updates: no checkbox, no button, no version check.
  await expect(tab.locator('input[type="checkbox"], [data-action*="update"]')).toHaveCount(0)
  await expect(tab).not.toContainText(/check for updates|auto/i)
  // Open folder makes the folder (a test run never shows it in Explorer).
  expect(existsSync(suiteWork)).toBe(false)
  await tab.locator('[data-action="open-work-folder"]').click()
  await expect.poll(() => existsSync(suiteWork)).toBe(true)
})

test('General: a Suite file with a work folder but no SuitePath says nothing about updates', async () => {
  const suiteWork = tmpDir('press-e2e-suitework-')
  const file = join(tmpDir('press-e2e-suitefile-'), 'LeafWorks.settings.json')
  writeFileSync(file, JSON.stringify({ DataFolder: suiteWork }))
  launched = await launch(undefined, { env: { PRESS_SUITE_SETTINGS: file } })
  const tab = await openGeneral(launched.page)
  await expect(tab.locator('[data-work-folder]')).toHaveText(suiteWork)
  await expect(tab.locator('[data-suite-managed]')).toHaveCount(0)
})

test('a broken Suite file is the same as no file: the test work folder is used', async () => {
  const file = join(tmpDir('press-e2e-suitefile-'), 'LeafWorks.settings.json')
  writeFileSync(file, '{"DataFolder": ')
  const work = tmpDir('press-e2e-work-')
  launched = await launch(undefined, { env: { PRESS_SUITE_SETTINGS: file, PRESS_WORK_FOLDER: work } })
  const tab = await openGeneral(launched.page)
  await expect(tab.locator('[data-work-folder]')).toHaveText(work)
  await expect(tab.locator('[data-suite-managed]')).toHaveCount(0)
})

test('Save as starts in the work folder for a document that was never saved', async () => {
  const { page, work } = await start()
  await launched!.app.evaluate(({ dialog }) => {
    ;(globalThis as any).__saveOptions = []
    dialog.showSaveDialog = (async (...args: any[]) => {
      ;(globalThis as any).__saveOptions.push(args[args.length - 1])
      return { canceled: true, filePath: '' }
    }) as unknown as typeof dialog.showSaveDialog
  })
  await page.evaluate(() => (globalThis as any).press.files.pickSave('Untitled.md'))
  const options = await launched!.app.evaluate(() => (globalThis as any).__saveOptions)
  expect(options[0].defaultPath).toBe(join(work, 'Untitled.md'))
  expect(existsSync(work)).toBe(true)
})
