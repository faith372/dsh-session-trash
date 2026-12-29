import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { zstdCompressSync } from 'node:zlib'
import { randomUUID } from 'node:crypto'
import { createTrash, apply } from '../index.js'

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-trash-test-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const root = path.join(home, 'sessions')
  const id = 'session-' + randomUUID()
  const dir = path.join(root, 'project', id)
  fs.mkdirSync(dir, { recursive: true })
  const header = { type: 'session', version: 4, id, createdAt: Date.now(), cwd: home }
  const file = path.join(dir, 'session.v4.jsonl.zstd')
  const old = path.join(dir, 'session.jsonl.zstd')
  const compress = h => zstdCompressSync(Buffer.from(JSON.stringify(h) + '\n'))
  fs.writeFileSync(file, Buffer.concat([compress(header), compress({ event: 'synthetic' })]))
  fs.writeFileSync(old, compress({ ...header, version: 0 }))
  const other = path.join(home, 'unrelated.txt')
  fs.writeFileSync(other, 'unchanged')
  const state = { busy: false, held: false, loaded: false, released: 0, child: false, removed: [] }
  const w = { sessionIds: [id], async detachSession(x) { this.sessionIds = this.sessionIds.filter(i => i !== x) } }
  const registry = {
    archivedSessionIds: [], pinnedSessionIds: [id], list: () => [w],
    async archiveSession(x) { this.archivedSessionIds.push(x); this.pinnedSessionIds = [] },
    async unarchiveSession(x) {
      trash.unarchiving({ sessionId: x })
      this.archivedSessionIds = this.archivedSessionIds.filter(i => i !== x)
    },
    async pinSession(x) { this.pinnedSessionIds.push(x) }
  }
  const store = {
    root, locate: () => ({ kind: 'jsonl', path: file }),
    stat: async x => x === id && fs.existsSync(file) ? { header, revision: '1', location: store.locate() } : undefined,
    list: async () => {
      const rows = fs.existsSync(file) ? [await store.stat(id)] : []
      if (state.child) rows.push({ header: { id: 'child', parentSession: id } })
      return rows
    },
    acquireWriteLease: async () => {
      if (state.held) throw Object.assign(Error(), { name: 'SessionAlreadyOwnedError' })
      return { release: async () => { state.released++ } }
    }
  }
  const ctx = { workspaceRegistry: registry, sessionPersistence: store, get: () => undefined,
    sessions: { get: () => state.loaded ? {} : undefined, list: () => [] },
    waterfall: async () => state.busy ? ['task'] : [],
    emit: (event, x) => state.removed.push([event, x]) }
  const trash = createTrash(ctx, home)
  const run = trash.run
  const move = () => run({ action: 'move', id, title: '合成会话' })
  const list = async () => (await run({ action: 'list' })).items
  const prepare = async () => {
    await move()
    return { action: 'purge', id, ticket: (await list())[0].ticket, confirmation: '删除' }
  }
  return { ctx, run, move, list, prepare, registry, state, id, home, dir, store, file, old, other, w, header, compress }
}

test('回收站跨重启保留，恢复原置顶，日志字节不变', async t => {
  const f = fixture(t)
  const data = fs.readFileSync(f.file)
  await f.move()
  const again = createTrash(f.ctx, f.home)
  const [item] = (await again.run({action:'list'})).items
  assert.equal(item.title, '合成会话')
  await again.run({ ...item, action: 'restore' })
  assert.deepEqual(await f.list(), [])
  assert.deepEqual(f.registry.pinnedSessionIds, [f.id])
  assert.deepEqual(fs.readFileSync(f.file), data)
})
test('普通归档独立，原生取消归档后旧凭证作废', async t => {
  const f = fixture(t)
  const request = await f.prepare()
  await f.registry.unarchiveSession(f.id)
  await f.registry.archiveSession(f.id)
  assert.deepEqual(await f.list(), [])
  await assert.rejects(f.move())
  await assert.rejects(f.run(request))
  assert.ok(fs.existsSync(f.file))
})
test('逐条确认后仅删除目标历史日志并刷新索引', async t => {
  const f = fixture(t)
  const request = await f.prepare()
  await assert.rejects(f.run({ ...request, confirmation: '' }))
  await assert.rejects(f.run({ ...request, ticket: randomUUID() }))
  await f.run(request)
  assert.equal(fs.existsSync(f.file) || fs.existsSync(f.old), false)
  assert.deepEqual(f.registry.archivedSessionIds, [])
  assert.deepEqual(f.w.sessionIds, [])
  assert.deepEqual(f.state.removed, [['api-session/removed', f.id]])
  assert.equal(fs.readFileSync(f.other, 'utf8'), 'unchanged')
  assert.deepEqual(await f.list(), [])
  await assert.rejects(f.run(request))
})
for (const reason of ['busy', 'held', 'loaded', 'child', 'unknown', 'header', 'link', 'outside']) {
  test('拒绝危险删除 ' + reason, async t => {
    const f = fixture(t)
    const request = await f.prepare()
    f.state[reason] = true
    if (reason === 'unknown') fs.writeFileSync(path.join(f.dir, 'note.txt'), 'keep')
    if (reason === 'header') fs.writeFileSync(f.old, f.compress({ ...f.header, id: randomUUID() }))
    if (reason === 'link') fs.linkSync(f.old, path.join(f.home, 'hard-link'))
    if (reason === 'outside') f.store.locate = () => ({ kind: 'jsonl', path: f.other })
    await assert.rejects(f.run(request))
    assert.ok(fs.existsSync(f.file) && fs.existsSync(f.old) && fs.existsSync(f.other))
    assert.equal((await f.list()).length, 1)
    if (reason === 'child' || reason === 'busy') assert.equal(f.state.released, 2)
  })
}
test('活动任务、非法编号及归档失败均不生成有效凭证', async t => {
  const f = fixture(t)
  f.state.busy = true
  await assert.rejects(f.move())
  await assert.rejects(f.run({ action: 'move', id: '../escape' }))
  f.state.busy = false
  f.registry.archiveSession = async () => { throw Error() }
  await assert.rejects(f.move())
  assert.deepEqual(await f.list(), [])
})
test('并发恢复和彻底删除串行化，恢复优先时不删除', async t => {
  const f = fixture(t)
  const req = await f.prepare()
  const result = await Promise.allSettled([f.run({ ...req, action: 'restore' }), f.run(req)])
  assert.deepEqual(result.map(r => r.status), ['fulfilled', 'rejected'])
  assert.ok(fs.existsSync(f.file))
})
test('归档会清理工作树时保留会话', async t => {
  const f = fixture(t)
  f.ctx.get = () => ({
    config: { retainOnArchive: { get: () => false } },
    reclamation: { projected: async () => ({worktree: [{owned: true}]}) }
  })
  await assert.rejects(f.move(), /工作树/)
  assert.deepEqual(f.registry.archivedSessionIds, [])
})
test('日志移除后可重试清理索引，不再尝试删除文件', async t => {
  const f = fixture(t)
  const req = await f.prepare()
  const detach = f.w.detachSession
  f.w.detachSession = async () => { throw Error('test') }
  await assert.rejects(f.run(req))
  assert.equal((await f.list())[0].deleted, true)
  assert.equal(fs.existsSync(f.file), false)
  f.w.detachSession = detach
  await f.run(req)
  assert.deepEqual(await f.list(), [])
  assert.equal(f.state.released, 2)
})
test('同一个会话再次移入时旧凭证失效', async t => {
  const f = fixture(t)
  const old = await f.prepare()
  await f.run({ ...old, action: 'restore' })
  const newer = await f.prepare()
  assert.notEqual(old.ticket, newer.ticket)
  await assert.rejects(f.run(old))
  assert.equal(fs.existsSync(f.file), true)
})
test('拒绝非所有者、跨站及非本机调用', async () => {
  let route
  apply({ effect: fn => fn(), on: () => {}, webServer: { register: r => { route = r } } })
  assert.equal(route.auth, 'required')
  for (const [kind, site, addr] of [['guest', 'same-origin', '::1'], ['owner','cross-site','::1'], ['owner','same-origin','192.0.2.1']]) {
    let status
    await route.handler({ method: 'POST', socket: {remoteAddress: addr},
      headers: { 'x-dsh-trash': '1', 'content-type': 'application/json', 'sec-fetch-site': site } },
      { writeHead: n => { status = n }, end: () => {} }, { principal: { kind } })
    assert.equal(status, 403)
  }
})
test('占用、运行、依赖、异常状态及恢复空闲，写锁即时释放', async t => {
  const f = fixture(t)
  await f.move()
  const status = async () => (await f.list())[0].status
  assert.equal(await status(), 'ready')
  assert.equal(f.state.released, 1)
  for (const [flag, code] of [['held','held'], ['busy','active'], ['loaded','loaded'], ['child','linked']]) {
    f.state[flag] = true
    assert.equal(await status(), code)
    f.state[flag] = false
  }
  assert.equal(await status(), 'ready')
  assert.equal(f.state.released, 2)
  f.store.list = async () => { throw Error('unavailable') }
  assert.equal(await status(), 'unknown')
  f.store.list = async () => []
  assert.equal(await status(), 'missing')
  f.state.busy = true
  assert.deepEqual(await f.run({action: 'activity', id:f.id}), { active: true })
})
test('按需只读预览，仅返回最近一轮文字、项目和时间，不写入标记', async t => {
  const f = fixture(t)
  f.w.title = '离线工作区'
  let reads = 0
  f.ctx.sessionQuery = { readSurface: async id => {
    reads++
    assert.equal(id, f.id)
    const user = text => ({ type:'user/message', time:21, data:{source:{kind:'user'},content:[{type:'text', text}]}})
    const reply = (...content) => ({type:'assistant/message', time:42, data:{message:{content}}})
    return {session: f.header, events: [
      user('旧消息'), reply({type:'text', text:'旧回复'}), user('最近提问'),
      reply({type:'tool-call',arguments:'秘密'}, {type:'text',text:'工具调用'}),
      {type:'tool/result',data:{content:'秘密'}},
      reply({type:'reasoning', text:'秘密'}, {type:'text',text:'答复'}),
      {type:'user/message',data:{source:{kind:'system'},content:[{type:'text',text:'秘密'}]}}
    ]}
  }}
  const req = { ...await f.prepare(), action:'preview' }
  assert.equal(reads,0)
  const leases = f.state.released
  const log = fs.readFileSync(f.file)
  const marker = path.join(f.home,'dsh-session-trash',f.id+'.json')
  const before = fs.readFileSync(marker)
  await assert.rejects(f.run({...req,ticket:randomUUID()}))
  assert.equal(reads,0)
  assert.deepEqual((await f.run(req)).preview, {project:'离线工作区',question:'最近提问',answer:'答复',updatedAt:42})
  assert.equal(f.state.released,leases)
  assert.deepEqual(fs.readFileSync(f.file),log)
  assert.deepEqual(fs.readFileSync(marker),before)
  await f.run({...req,action:'restore'})
  await assert.rejects(f.run(req))
  assert.equal(reads,1)
})
test('预览截断长消息，未回复的提问不会拼接上轮回答', async t => {
  const f=fixture(t)
  const req={...await f.prepare(),action:'preview'}
  const user = text => ({type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text}]}})
  f.ctx.sessionQuery={ readSurface: async () => ({session:f.header,events:[
    user('a'),{type:'assistant/message',data:{message:{content:[{type:'text',text:'b'}]}}},user('文'.repeat(500))
  ]})}
  const result=(await f.run(req)).preview
  assert.equal(result.question,'文'.repeat(220)+'…')
  assert.equal(result.answer,'')
  f.ctx.sessionQuery.readSurface=async()=>({session:{...f.header,createdAt:0},events:[]})
  await assert.rejects(f.run(req))
})

test('新版宿主可以恢复旧凭证并保留迁移前后的日志', async t => {
  const f = fixture(t)
  const ticket = randomUUID()
  const entry = { id: f.id, ticket, title: '升级前的会话', pinned: true,
    createdAt: f.header.createdAt, movedAt: Date.now() }
  const folder = path.join(f.home, 'dsh-session-trash')
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, f.id + '.json'), JSON.stringify(entry))
  const v3 = path.join(f.dir, 'session.v3.jsonl')
  fs.writeFileSync(v3, JSON.stringify({ ...f.header, version: 3 }) + '\n')
  const files = [f.old, v3, f.file]
  const before = files.map(file => fs.readFileSync(file))
  await f.registry.archiveSession(f.id)
  const fresh = createTrash(f.ctx, f.home)
  const [item] = (await fresh.run({ action: 'list' })).items
  assert.equal(item.status, 'ready')
  assert.equal(item.ticket, ticket)
  await fresh.run({ action: 'restore', id: f.id, ticket })
  assert.deepEqual(f.registry.pinnedSessionIds, [f.id])
  assert.deepEqual(files.map(file => fs.readFileSync(file)), before)
  assert.deepEqual(await f.list(), [])
})

test('出现未知版本的会话日志时保留所有版本并允许恢复', async t => {
  const f = fixture(t)
  const request = await f.prepare()
  const next = path.join(f.dir, 'session.v5.jsonl')
  fs.writeFileSync(next, JSON.stringify({ ...f.header, version: 5 }))
  assert.equal((await f.list())[0].status, 'unknown')
  await assert.rejects(f.run(request), /未知文件/)
  assert.ok([f.old, f.file, next].every(file => fs.existsSync(file)))
  await f.run({ ...request, action: 'restore' })
  assert.deepEqual(f.registry.archivedSessionIds, [])
})

test('非 JSONL 存储不会归档或创建删除凭证', async t => {
  const f = fixture(t)
  f.store.locate = () => ({ kind: 'sqlite' })
  await assert.rejects(f.move(), /仅支持/)
  assert.deepEqual(f.registry.archivedSessionIds, [])
  assert.deepEqual(await f.list(), [])
})
