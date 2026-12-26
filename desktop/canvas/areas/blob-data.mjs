export const readable = async t => {
  const cdp = await t.page.context().newCDPSession(t.page)
  await cdp.send('Page.setBypassCSP', { enabled: true })
  await t.page.reload()
  await t.page.locator('#app > *').first().waitFor({ state: 'attached' })
  const isPop = await t.page.evaluate(() => location.hash.startsWith('#pop/'))
  if (!isPop) await t.button('Expand sidebar').click()
  await t.settle(350)
}
