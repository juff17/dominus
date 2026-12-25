export const toastOnly = act => ({
  clip: '.toast',
  act: async t => {
    await act(t)
    const toast = t.page.locator('.toast')
    await toast.waitFor()
    await toast.evaluate(e => { e.style.willChange = 'transform' })
  },
})
