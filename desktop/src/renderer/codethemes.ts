// highlight.js's schemes, bundled as text (build.mjs) and put in the page
// once, scoped (codecolours.ts). Kept apart from codecolours.ts so its
// tests run under Node, which can't import a stylesheet.

import atomOneDark from 'highlight.js/styles/atom-one-dark.css'
import dracula from 'highlight.js/styles/base16/dracula.css'
import gruvbox from 'highlight.js/styles/base16/gruvbox-dark-medium.css'
import solarized from 'highlight.js/styles/base16/solarized-dark.css'
import githubDarkDimmed from 'highlight.js/styles/github-dark-dimmed.css'
import githubDark from 'highlight.js/styles/github-dark.css'
import monokai from 'highlight.js/styles/monokai.css'
import nord from 'highlight.js/styles/nord.css'
import tokyoNight from 'highlight.js/styles/tokyo-night-dark.css'
import vs2015 from 'highlight.js/styles/vs2015.css'
import { SCHEMES, type Scheme, scoped } from './codecolours.ts'

const CSS: Record<(typeof SCHEMES)[keyof typeof SCHEMES], string> = {
  'github-dark': githubDark,
  'github-dark-dimmed': githubDarkDimmed,
  'atom-one-dark': atomOneDark,
  vs2015,
  monokai,
  'base16/dracula': dracula,
  nord,
  'tokyo-night-dark': tokyoNight,
  'base16/gruvbox-dark-medium': gruvbox,
  'base16/solarized-dark': solarized,
}

let added = false
export function showCodeColours(scheme: Scheme): void {
  if (!added) {
    const style = document.createElement('style')
    style.id = 'code-colours'
    style.textContent = Object.entries(SCHEMES)
      .map(([name, file]) => scoped(CSS[file], name))
      .join('\n')
    document.head.append(style)
    added = true
  }
  document.documentElement.dataset.code = scheme
}
