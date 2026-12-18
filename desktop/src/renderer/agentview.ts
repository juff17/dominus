export const isAgentView = (title: string): boolean => /(^|· )claude agents$/.test(title.trim())
