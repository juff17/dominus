// The mouse wheel in an SGR mouse report. Bit 64 marks the wheel, and the
// low two bits say which way: 64 up, 65 down, 66 left and 67 right, the last
// two from a tilting wheel or a touchpad's sideways swipe. Shift, Alt and
// Ctrl (4, 8, 16) can be held with any of them. Testing only bit 1, as the
// views once did, read a sideways swipe as up or down.
export type Wheel = 'up' | 'down' | 'left' | 'right'

const WAYS: readonly Wheel[] = ['up', 'down', 'left', 'right']

export function wheelOf(button: number): Wheel | null {
  if ((button & 64) === 0 || (button & 128) !== 0) return null
  return WAYS[button & 3] ?? null
}

// Up and down as -1 and 1, the step a list or a caret moves; 0 for a
// sideways swipe or no wheel at all.
export function wheelStep(button: number): -1 | 0 | 1 {
  const w = wheelOf(button)
  if (w === 'up') return -1
  return w === 'down' ? 1 : 0
}
