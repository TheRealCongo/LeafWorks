// The last committed text of a file, for Review › Compare: `git show HEAD:<path>`. Null when git is not on the PATH,
// the file is not in a repository, or the file is not in the last commit. Git runs without a window.
import { execFile } from 'child_process'
import path from 'path'

export type GitRun = (args: string[], cwd: string) => Promise<Buffer>

const run: GitRun = (args, cwd) =>
  new Promise((resolve, reject) => {
    execFile('git', args, { cwd, windowsHide: true, encoding: 'buffer', maxBuffer: 100 * 1024 * 1024, timeout: 15_000 }, (err, stdout) => (err ? reject(err) : resolve(stdout)))
  })

/** The text of `file` as it is in HEAD, or null. */
export async function gitHeadText(file: string, git: GitRun = run): Promise<string | null> {
  try {
    const out = await git(['show', `HEAD:./${path.basename(file)}`], path.dirname(file))
    return out.toString('utf8')
  } catch {
    return null
  }
}
