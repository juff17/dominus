.pragma library

var STALE_AFTER = 3

var IDLE_POLL_MS = 10000

var FALLBACK = {
    title: "Agents",
    openDesktop: "Open Dominus",
    nothingRunning: "Nothing running",
    allQuiet: "All quiet. No agent is running.",
    actFailed: "The tray command failed: {err}",
    stale: "Not updating: {err}",
    staleSince: "Not updating since {time}: {err}",
    exited: "it exited with {code}",
    printedNothing: "it printed nothing",
    timedOut: "it took too long and was stopped",
    noSnapshot: "it printed no snapshot"
}

function lookup(from, path) {
    let at = from
    for (const part of path.split(".")) {
        if (!at || typeof at !== "object" || !(part in at)) return undefined
        at = at[part]
    }
    return at
}

function say(words, path, vars) {
    let v = lookup(words, path)
    if (v === undefined) v = lookup(FALLBACK, path)
    if (v && typeof v === "object" && "other" in v) v = vars && vars.n === 1 && "one" in v ? v.one : v.other
    if (typeof v !== "string") return ""
    return v.replace(/\{(\w+)\}/g, (all, name) => (vars && name in vars ? String(vars[name]) : all))
}

function isWords(data) {
    return !!data && typeof data.title === "string" && !!data.actions
}

function parse(run, words) {
    const out = String(run.stdout || "").trim()
    try {
        const data = JSON.parse(out)
        if (data && typeof data === "object") return { data: data }
    } catch (e) {
    }
    const err = why(run.stderr)
    const code = run["exit code"]
    if (code === 124 && !out) return { err: say(words, "timedOut") }
    return { err: err || out.split("\n").pop() || (code ? say(words, "exited", { code: code }) : say(words, "printedNothing")) }
}

function why(stderr) {
    const lines = String(stderr || "")
        .split("\n")
        .map(l => l.trim())
        .filter(l => l !== "" && !/^Node\.js v\d/.test(l) && !/^\^+$/.test(l))
    const error = lines.find(l => /^(?:[A-Z]\w*)?(?:Error|Exception)\b/.test(l))
    return error || lines.filter(l => !/^at /.test(l)).pop() || ""
}

function missingWords(words, items) {
    if (!isWords(words)) return false
    return (items || []).some(it => (it.actions || []).some(a => typeof words.actions[a] !== "string"))
}

function namesWindow(title, name) {
    if (!name) return false
    const quoted = String(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    return new RegExp("(^|[^\\w-])" + quoted + "($|[^\\w-])").test(String(title || ""))
}

function pollInterval(fast, expanded, snap, busy) {
    const c = (snap && snap.counts) || {}
    const urgent = expanded || c.you > 0 || c.broke > 0 || Object.keys(busy || {}).length > 0
    return urgent ? fast : Math.max(fast, IDLE_POLL_MS)
}

function isSnapshot(data) {
    return !!data && Array.isArray(data.items) && !!data.counts
}

function staleLine(err, lastGood, words) {
    if (!lastGood) return say(words, "stale", { err: err })
    return say(words, "staleSince", { time: new Date(lastGood).toTimeString().slice(0, 5), err: err })
}
