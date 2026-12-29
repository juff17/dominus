export const COLORS = {
  well: '#151517',
  sheet: '#1e1e21',
  float: '#232327',
  gray1: '#2b2b2f',
  gray2: '#38383d',
  gray6: '#9a9aa3',
  text: '#f3f3f5',
  blue: '#7fb0f5',
  violet: '#b79af0',
  yellow: '#dcc274',
} as const

const FONT = '"JetBrains Mono", ui-monospace, monospace'

export const MERMAID_CONFIG = {
  theme: 'base',
  fontFamily: FONT,
  sequence: { actorFontFamily: FONT, noteFontFamily: FONT, messageFontFamily: FONT },
  themeVariables: {
    darkMode: true,
    background: COLORS.well,
    fontFamily: FONT,
    textColor: COLORS.text,
    primaryColor: COLORS.gray1,
    primaryTextColor: COLORS.text,
    primaryBorderColor: COLORS.blue,
    secondaryColor: COLORS.gray2,
    tertiaryColor: COLORS.sheet,
    lineColor: COLORS.gray6,
    edgeLabelBackground: COLORS.well,
    clusterBkg: COLORS.float,
    clusterBorder: COLORS.violet,
    noteBkgColor: COLORS.gray2,
    noteTextColor: COLORS.text,
    noteBorderColor: COLORS.yellow,
    actorBkg: COLORS.gray1,
    actorBorder: COLORS.blue,
    actorTextColor: COLORS.text,
    signalColor: COLORS.gray6,
    signalTextColor: COLORS.text,
    dropShadow: 'none',
  },
}
