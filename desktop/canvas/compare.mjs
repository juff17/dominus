const inPage = async ([a, b]) => {
  const load = async (base64, blur) => {
    const img = new Image()
    img.src = `data:image/png;base64,${base64}`
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = img.width
    canvas.height = img.height
    const pen = canvas.getContext('2d')
    if (blur) pen.filter = 'blur(2.2px)'
    pen.drawImage(img, 0, 0)
    return pen.getImageData(0, 0, img.width, img.height)
  }
  const share = (p, q, limit) => {
    const width = Math.min(p.width, q.width), height = Math.min(p.height, q.height)
    let off = 0
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const i = (y * p.width + x) * 4, j = (y * q.width + x) * 4
        const by = Math.abs(p.data[i] - q.data[j]) + Math.abs(p.data[i + 1] - q.data[j + 1]) + Math.abs(p.data[i + 2] - q.data[j + 2])
        if (by > limit) off++
      }
    return Math.round((off / (width * height)) * 1e5) / 1e3
  }
  return { exact: share(await load(a), await load(b), 48), blurred: share(await load(a, true), await load(b, true), 60) }
}

export const compare = (page, a, b) => page.evaluate(inPage, [a.toString('base64'), b.toString('base64')])

const EXACT = 0.35
const BLURRED = 0.3
export const isOff = ({ exact, blurred }) => exact > EXACT && blurred > BLURRED
