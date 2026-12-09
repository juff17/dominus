export type Diagram = {
  id: string
  title: string
  mermaid: string
  svg?: string
  file: string
  width: number
  height: number
  opened: number
}

export type View = {
  zoom: number
  x: number
  y: number
}

declare module 'claude-code' {
  interface PluginState {
    'diagram-pane': {
      diagrams: Shaped<Diagram[]>
      current: number
      view: View
      logOpen: boolean
      redraws: number
    }
  }
}
