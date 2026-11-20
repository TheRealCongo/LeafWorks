// Choosing a stamp: the four text stamps, or a picture. The choice is kept until the stamp is placed on a page.
import { chooseDialog } from '../../ui/dialogs'
import { notify } from '../../store/notices'
import { TEXT_STAMPS, setUi } from '../../store/pdfUi'

export async function pickStamp(): Promise<void> {
  const pick = await chooseDialog({
    title: 'Stamp',
    message: 'Choose a stamp, then click the page where it goes. A text stamp carries your name and the date.',
    choices: [
      { id: 'cancel', label: 'Cancel' },
      ...TEXT_STAMPS.map((t) => ({ id: t, label: t })),
      { id: 'picture', label: 'Picture...' }
    ]
  })
  if (!pick || pick === 'cancel') return
  if (pick === 'picture') {
    const paths = await window.press.pdf.pick('image')
    if (!paths?.[0]) return
    try {
      const file = await window.press.pdf.read(paths[0])
      setUi({ stamp: { image: file.bytes }, tool: 'stamp' })
    } catch (e) {
      notify('error', e instanceof Error ? e.message : String(e))
      return
    }
  } else {
    setUi({ stamp: { label: pick }, tool: 'stamp' })
  }
  notify('info', 'Click the page where the stamp goes. You can move and resize it before saving.')
}
