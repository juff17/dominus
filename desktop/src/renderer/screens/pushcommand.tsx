export function PushCommand({ push }: { push: { branch: string; remote?: string; command?: string; lease: string; head: string } | null }) {
  return (
    <section aria-label="Command" style={{ flex: '1 1 300px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <h3 style={{ fontSize: 13 }}>Command</h3>
      <code class="mono" style={{ padding: '8px 10px', borderRadius: 8, background: 'var(--crust)', fontSize: 11.5, lineHeight: '17px', color: 'var(--subtext0)', whiteSpace: 'pre-wrap' }}>
        {push && (push.command || `git push --force-with-lease=${push.branch}:${push.lease} ${push.remote || 'origin'} ${push.head || 'HEAD'}:refs/heads/${push.branch}`)}
      </code>
    </section>
  )
}
