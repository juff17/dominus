export const handBackPrompt = (what: string): string => `The user settled a proposal of yours in Dominus's Approvals, after your turn had ended: ${what.replace(/\s+/g, ' ').trim()}`
