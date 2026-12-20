const two = (n: number): string => String(n).padStart(2, '0')

export function timeOf(ms: number): string {
  const d = new Date(ms)
  return `${two(d.getHours())}:${two(d.getMinutes())}`
}
