import { type Route, Screen, currentNav, go } from '../api.ts'

export const monitorRoute = (id: string, from: Screen): Route => (from === Screen.Session ? { screen: Screen.Session, id } : { screen: Screen.Monitors, tab: 'running', id })
export const showMonitor = (id: string): void => void go(monitorRoute(id, currentNav().route.screen))
