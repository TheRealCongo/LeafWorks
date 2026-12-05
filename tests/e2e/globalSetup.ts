// The e2e run's global setup: every temp folder of the run goes in one press-e2e-run-* folder, deleted at the end.
import { tempRoot } from '../tempRoot'

export default function setup(): () => Promise<void> {
  return tempRoot('press-e2e-run-')
}
