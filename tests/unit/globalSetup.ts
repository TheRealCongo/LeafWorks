// The unit run's global setup: every temp folder of the run goes in one press-unit-run-* folder, deleted at the end.
import { tempRoot } from '../tempRoot'

export default function setup(): () => Promise<void> {
  return tempRoot('press-unit-run-')
}
