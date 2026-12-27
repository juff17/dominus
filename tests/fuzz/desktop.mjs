import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { REPO } from '../harness.mjs'

/** @param {string} path under desktop/src @returns {Promise<any>} */
export const fromDesktop = path => import(pathToFileURL(join(REPO, 'desktop/src', path)).href)
