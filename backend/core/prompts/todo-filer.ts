export type Filing = { command: string; id: string; where: string; cli?: string; pictures?: string; message: string }

export function todoFiler({ command, id, where, cli, pictures, message }: Filing): string {
  const run = cli ? ` Run dominus-todo as ${cli}.` : ''
  const shown = pictures ? ` ${pictures} Keep each [Image #n] in the title or note, where the message has it.` : ''
  return `${command} File this todo from the Todo screen as filing ${id}. It was typed in ${where}.${run}${shown} The message: ${message}`
}
