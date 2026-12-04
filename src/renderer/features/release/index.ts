// The release parts of the interface: Settings > General, the tour and What's new (palette commands), and what the
// window opens with on a new profile or after an update.
import { GeneralTab } from '../settings/GeneralTab'
import { openTour, openWhatsNew, startIntro } from '../../pages/library/Welcome'
import { registerCommand, registerSettingsTab } from '../../ui/registry'

export function installRelease(): void {
  // The one General tab (profile, work folder, what opens on start). After Appearance (20), which stays the tab Settings
  // opens on; it sorts after Agents by name, as it always did.
  registerSettingsTab({ id: 'general', label: 'General', order: 30, Component: GeneralTab })
  registerCommand({ id: 'help.welcome', label: 'Welcome tour', run: openTour })
  registerCommand({ id: 'help.whatsnew', label: "What's new", run: openWhatsNew })
  startIntro()
}
