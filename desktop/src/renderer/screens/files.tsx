import { createPortal } from 'preact/compat'
import { useState } from 'preact/hooks'
import { useApi } from '../api.ts'
import type { Got } from '../endpoints.ts'
import { Dialog, Pill } from '../parts.tsx'
import { Empty } from '../ui.tsx'
import { Button } from '../button.tsx'

type Kept = Got<'GET /v1/proposals/{proposalId}/files/{n}'>

export function Files({ paths, src }: { paths: string[]; src: (n: number) => string }) {
  const [open, setOpen] = useState<number | null>(null)
  return (
    <section aria-label="Files" class="col tight">
      <span class="lbl">
        Files it will attach <Pill>{paths.length}</Pill>
      </span>
      <div class="thumbs" data-testid="files">
        {paths.map((path, n) => (
          <Button key={n} class="mono" onClick={() => setOpen(n)}>
            {path.split('/').pop()}
          </Button>
        ))}
      </div>
      {open !== null && paths[open] && <FileView src={src(open)} name={paths[open].split('/').pop() ?? ''} close={() => setOpen(null)} />}
    </section>
  )
}

function FileView({ src, name, close }: { src: string; name: string; close: () => void }) {
  const { data, error } = useApi<Kept>(src)
  return createPortal(
    <Dialog label={`File ${name}`} title={<span class="mono shot-name">{name}</span>} close={close} width="wide" isCloseFocused>
      {data?.text != null ? (
        <>
          {data.isCut && <Empty isSmall>This shows the start of the file. All of it is attached.</Empty>}
          <div class="quote ap-prose file-text" data-testid="file-text">
            {data.text}
          </div>
        </>
      ) : (
        <Empty>{error ? `Couldn’t read the file: ${error}` : data ? `This file isn’t text, so it can’t be shown here (${Math.ceil(data.bytes / 1024).toLocaleString('en-US')} KB).` : 'Reading the file…'}</Empty>
      )}
    </Dialog>,
    document.body,
  )
}
