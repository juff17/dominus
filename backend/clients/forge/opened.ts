export type Opener = { session: string; agent: string; ticket: string; title: string }

export type Opened = { url: string; ticket: string; at: number }

export type LinkedPr = Omit<Opened, 'at'> & { title: string }
