import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { zstdDecompressSync } from 'node:zlib'

export const name = 'dsh-session-trash'
export const inject = ['webServer', 'workspaceRegistry', 'sessions', 'sessionPersistence', 'sessionQuery']
const valid = id => typeof id === 'string' && /^session-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)
const generation = /^session(?:\.v[1-4])?\.jsonl(?:\.zstd)?$/
class Refusal extends Error {}
function check(ok, message = '会话记录与此版本不匹配，已停止操作。') {
  if (!ok) throw new Refusal(message)
}
function ordinary(file, directory = false) {
  const st = fs.lstatSync(file)
  check(!st.isSymbolicLink() && (directory ? st.isDirectory() : st.isFile() && st.nlink === 1),
    '检测到链接或异常文件，已停止操作。')
}
function verifyLog(file, entry) {
  ordinary(file)
  const fd = fs.openSync(file, 'r')
  try {
    const bytes = Buffer.alloc(256 * 1024)
    const prefix = bytes.subarray(0, fs.readSync(fd, bytes))
    const raw = file.endsWith('.zstd') ? zstdDecompressSync(prefix, { maxOutputLength: 1024 * 1024 }) : prefix
    const header = JSON.parse(raw.toString('utf8').split('\n', 1)[0])
    check(header.type === 'session' && header.id === entry.id && header.createdAt === entry.createdAt)
  } finally { fs.closeSync(fd) }
}

// Only touch the built-in JSONL layout. Never accept a path from the browser.
function inspect(root, store, stat, entry, headers = true) {
  check(stat?.location?.kind === 'jsonl' && stat.header.id === entry.id &&
    stat.header.createdAt === entry.createdAt && !stat.header.parentSession)
  const file = stat.location.path
  const dir = path.dirname(file)
  check(path.resolve(store.root) === root && path.dirname(path.dirname(dir)) === root &&
    path.basename(dir) === entry.id && path.dirname(store.locate(stat.header).path) === dir &&
    generation.test(path.basename(file)))
  for (const part of [root, path.dirname(dir), dir]) ordinary(part, true)
  check(path.relative(fs.realpathSync(root), fs.realpathSync(dir)) === path.relative(root, dir))
  const logs = []
  for (const base of fs.readdirSync(dir)) {
    if (base === 'session.lock') {
      if (fs.lstatSync(path.join(dir, base)).isSymbolicLink()) throw new Refusal('锁文件异常。')
      continue
    }
    check(generation.test(base), '存在未知文件，请保留此会话并检查存储版本。')
    const candidate = path.join(dir, base)
    if (headers) verifyLog(candidate, entry)
    else ordinary(candidate)
    logs.push(candidate)
  }
  check(logs.includes(file))
  // Keep the current readable generation until every older version has gone.
  return [...logs.filter(x => x !== file), file]
}

// Only plain text from the current surface. Never serialize the full event or tool payload.
function excerpt(blocks, limit) {
  if (!Array.isArray(blocks)) return ''
  let out = ''
  for (const b of blocks) {
    if (b?.type !== 'text' || typeof b.text !== 'string') continue
    out += (out ? '\n' : '') + b.text.trim().slice(0, limit + 2)
    if (out.length > limit) break
  }
  const chars = Array.from(out)
  return chars.length > limit ? chars.slice(0, limit).join('') + '…' : out
}
function recent(events) {
  let question = '', answer = '', updatedAt = 0
  for (const { type, data, time } of events) {
    if (type === 'user/message' && data?.source?.kind === 'user') {
      question = excerpt(data.content, 220) || '这条消息没有可预览的文字。'
      answer = ''
    } else if (type === 'assistant/message' && question) {
      const blocks = data?.message?.content
      if (!Array.isArray(blocks) || blocks.some(b => b?.type === 'tool-call')) continue
      const text = excerpt(blocks, 360)
      if (!text) continue
      answer = text
    } else continue
    if (Number.isFinite(time)) updatedAt = Math.max(updatedAt, time)
  }
  return { question, answer, updatedAt }
}

export function createTrash(ctx, home = path.join(os.homedir(), '.dsh')) {
  const root = path.join(home, 'sessions')
  const folder = path.join(home, name)
  const registry = ctx.workspaceRegistry
  const store = ctx.sessionPersistence
  const archived = id => registry.archivedSessionIds.includes(id)
  const loaded = id => !!ctx.sessions.get(id)
  const marker = id => {
    check(valid(id))
    ordinary(home, true)
    if (!fs.existsSync(folder)) fs.mkdirSync(folder, { mode: 0o700 })
    ordinary(folder, true)
    return path.join(folder, id + '.json')
  }
  function read(id) {
    const file = marker(id)
    if (!fs.existsSync(file)) return
    ordinary(file)
    const entry = JSON.parse(fs.readFileSync(file, 'utf8'))
    check(entry.id === id && typeof entry.ticket === 'string' && entry.ticket.length === 36)
    return entry
  }
  function forget(id) {
    if (valid(id) && fs.existsSync(folder) && read(id)) fs.unlinkSync(marker(id))
  }
  function save(entry) {
    const file = marker(entry.id)
    const temp = file + '.' + randomUUID() + '.tmp'
    fs.writeFileSync(temp, JSON.stringify(entry), { flag: 'wx', mode: 0o600, flush: true })
    fs.renameSync(temp, file)
  }
  async function active(id) {
    const activity = await ctx.waterfall('workspace/session-activity', { sessionId: id }, () => Promise.resolve([]))
    return activity.length > 0
  }
  async function idle(id) {
    check(!await active(id), '此会话仍有任务运行，请等任务结束。')
  }
  async function move(id, title) {
    check(!archived(id), '此会话已归档，请先取消归档。')
    await idle(id)
    const stat = await store.stat(id)
    check(stat?.header?.id === id && !stat.header.parentSession && Number.isFinite(stat.header.createdAt)
      && stat.location?.kind === 'jsonl' && path.resolve(store.root) === root, '仅支持已保存到本机的独立会话。')
    const wt = ctx.get('worktrees')
    if (wt?.reclamation && !wt.config.retainOnArchive.get()) {
      const created = loaded(id) ? wt.projection.stateOf(ctx.sessions.get(id)).created
        : (await wt.reclamation.projected(id)).worktree
      check(Array.isArray(created) && !created.length, '此会话创建过 Git 工作树，归档可能触发清理，已保留原状。')
    }
    check(!archived(id))
    const entry = { id, ticket: randomUUID(), title: typeof title === 'string' ? title.trim().slice(0, 200) : '',
      createdAt: stat.header.createdAt, movedAt: Date.now(), pinned: registry.pinnedSessionIds.includes(id) }
    // Write the small recovery ticket first. A failed archive must never create a purgeable orphan.
    save(entry)
    try { await registry.archiveSession(id) }
    catch (err) {
      if (!archived(id)) forget(id)
      throw err
    }
    check(archived(id) && read(id)?.ticket === entry.ticket, '会话状态已变化，请刷新列表。')
    return { message: '已移入会话回收站。' }
  }
  async function status(entry, stat, parents) {
    const { id } = entry
    try {
      if (await active(id)) return 'active'
      if (loaded(id)) return 'loaded'
      if (!parents) return 'unknown'
      if (parents.has(id)) return 'linked'
      if (entry.deleted) return stat ? 'unknown' : 'ready'
      if (!stat) return 'missing'
      inspect(root, store, stat, entry, false)
      // Windows Harness uses a non-blocking named semaphore. Release immediately.
      const lease = await store.acquireWriteLease(stat.header)
      await lease.release()
      return loaded(id) ? 'loaded' : 'ready'
    } catch (err) {
      return err?.name === 'SessionAlreadyOwnedError' || err?.code === 'EBUSY' ? 'held' : 'unknown'
    }
  }
  async function list() {
    if (!fs.existsSync(folder)) return { items: [] }
    ordinary(folder, true)
    const items = []
    for (const file of fs.readdirSync(folder)) {
      if (!file.endsWith('.json')) continue
      const id = file.slice(0, -5)
      if (!valid(id)) continue
      const entry = read(id)
      if (!entry) continue
      if (!archived(id) && !entry.deleted) { forget(id); continue }
      items.push(entry)
    }
    if (!items.length) return { items }
    const stored = new Map()
    let parents
    try {
      const all = await store.list()
      for (const stat of all) stored.set(stat.header.id, stat)
      parents = new Set([...all, ...ctx.sessions.list()].map(s => s.header?.parentSession || s.parentSession))
    } catch { /* Failed inventory must not look like an idle session. */ }
    for (const entry of items) entry.status = await status(entry, stored.get(entry.id), parents)
    return { items: items.filter(e => e.deleted || archived(e.id)).sort((a, b) => b.movedAt - a.movedAt) }
  }
  async function preview(entry) {
    const { id, ticket, createdAt } = entry
    check(!entry.deleted && archived(id), '此会话已无法预览。')
    const stat = await store.stat(id)
    inspect(root, store, stat, entry, false)
    const surface = await ctx.sessionQuery.readSurface(id)
    check(surface.session.id === id && surface.session.createdAt === createdAt)
    const after = await store.stat(id)
    check(archived(id) && !current(id, ticket).deleted && after?.revision === stat.revision,
      '会话已变化，请刷新后再预览。')
    const workspace = registry.list().find(w => w.sessionIds.includes(id))
    const project = workspace?.title?.trim() || path.basename(workspace?.path || stat.header.cwd || '') || '未关联项目'
    const result = recent(surface.events)
    return { preview: { ...result, project, updatedAt: result.updatedAt || createdAt } }
  }
  function current(id, ticket) {
    const entry = read(id)
    check(entry && entry.ticket === ticket && (archived(id) || entry.deleted),
      '会话已恢复或状态已变化，请刷新回收站。')
    return entry
  }
  async function restore(entry) {
    const { id } = entry
    check(!entry.deleted && (await store.stat(id))?.header?.createdAt === entry.createdAt,
      '找不到对应的本地记录，请检查会话文件。')
    await registry.unarchiveSession(id)
    forget(id)
    if (entry.pinned) {
      try { await registry.pinSession(id) }
      catch { return { message: '会话已恢复，请手动重新置顶。' } }
    }
    return { message: '会话已恢复。' }
  }
  async function finish(entry) {
    const { id } = entry
    check(!loaded(id) && !(await store.stat(id)))
    for (const w of registry.list()) if (w.sessionIds.includes(id)) await w.detachSession(id)
    if (archived(id)) await registry.unarchiveSession(id)
    ctx.emit('api-session/removed', id)
    forget(id)
    return { message: '本地会话日志已彻底删除。' }
  }
  async function purge(entry) {
    const { id, ticket } = entry
    if (entry.deleted) return finish(entry)
    const busy = '会话仍在内存中或被占用。请完全退出并重开 Harness，直接进入设置里的会话回收站再试。'
    check(!loaded(id), busy)
    const before = await store.stat(id)
    inspect(root, store, before, entry)
    let lease
    try { lease = await store.acquireWriteLease(before.header) }
    catch { throw new Refusal(busy) }
    try {
      await idle(id)
      const all = await store.list()
      const after = await store.stat(id)
      current(id, ticket)
      check(!loaded(id) && archived(id) && before.revision === after?.revision, busy)
      check(!all.some(row => row.header.parentSession === id) &&
        !ctx.sessions.list().some(s => s.header?.parentSession === id || s.parentSession === id),
        '其他会话或子任务仍依赖这条记录，已阻止彻底删除。你仍可恢复它。')
      const logs = inspect(root, store, after, entry)
      // No await between the final checks and removing the verified generations.
      for (const log of logs) fs.unlinkSync(log)
      save({ ...entry, deleted: true, title: '' })
    } finally { await lease.release() }
    return finish(entry)
  }
  let queue = Promise.resolve()
  async function dispatch(input) {
    const { action, id, ticket, confirmation, title } = input
    if (action === 'list') return list()
    check(valid(id))
    if (action === 'activity') return { active: await active(id) }
    if (action === 'move') return move(id, title)
    const entry = current(id, ticket)
    if (action === 'preview') return preview(entry)
    if (action === 'restore') return restore(entry)
    check(action === 'purge' && confirmation === '删除', '请输入“删除”确认。')
    return purge(entry)
  }
  return {
    run(input) {
      const task = queue.then(() => dispatch(input))
      queue = task.catch(() => {})
      return task
    },
    unarchiving({ sessionId }) {
      if (valid(sessionId) && fs.existsSync(folder) && !read(sessionId)?.deleted) forget(sessionId)
    }
  }
}

export function apply(ctx) {
  const trash = createTrash(ctx)
  // Invalidate the ticket only after a native restore has committed.
  let archived
  ctx.on('domain/changed', change => {
    if (change.domain !== 'workspace' || change.table !== '' || change.operation !== 'put') return
    const next = change.value?.archivedSessionIds
    if (!Array.isArray(next)) return
    for (const sessionId of archived || []) {
      if (!next.includes(sessionId)) {
        try { trash.unarchiving({ sessionId }) } catch { /* list() also reconciles */ }
      }
    }
    archived = [...next]
  })
  ctx.on('workspace/session-unarchiving', () => { archived = [...ctx.workspaceRegistry.archivedSessionIds] })
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/api/dsh-session-trash', auth: 'required',
    async handler(req, res, peer) {
      const respond = (status, payload) => {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end(JSON.stringify(payload))
      }
      const headers = req.headers
      if (peer?.principal?.kind !== 'owner' || !['::1', '127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
        req.method !== 'POST' || headers['x-dsh-trash'] !== '1' || headers['content-type'] !== 'application/json' ||
        (headers['sec-fetch-site'] && !['same-origin', 'none'].includes(headers['sec-fetch-site'])))
        return respond(403, { error: '请从本机 Harness 打开回收站。' })
      try {
        let body = ''
        req.setEncoding('utf8')
        for await (const part of req) {
          body += part
          check(body.length < 4096)
        }
        const result = await trash.run(JSON.parse(body))
        respond(200, result)
      } catch (error) {
        const message = error instanceof Refusal ? error.message :
          error?.name === 'WorkspaceActiveSessionError' ? '此会话仍有任务运行。' :
          '操作未完成，请刷新回收站并检查本地文件是否被占用。'
        respond(409, { error: message })
      }
    }
  }), 'dsh-session-trash: local owner commands')
}
