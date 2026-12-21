window.__ModuleLoader__.load({
  id: 'dsh-session-trash',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const api = async input => {
      const response = await fetch('/api/dsh-session-trash', {
        method: 'POST', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'X-DSH-Trash': '1' },
        body: JSON.stringify(input)
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok || (!result.items && !result.message && !result.preview && typeof result.active !== 'boolean'))
        throw new Error(result.error || '回收站未连接，请检查插件是否已加载。')
      return result
    }
    const title = item => item.title || '未命名会话'
    const red = 'var(--dsw-alias-label-error, light-dark(#b12730, #ff989d))'
    const ink = 'var(--dsw-alias-label-primary, CanvasText)'
    const layer = 'var(--dsw-alias-bg-layer-1, Canvas)'
    const soft = 'color-mix(in srgb, ' + ink + ' 5%, transparent)'
    const muted = 'var(--dsw-alias-label-secondary, GrayText)'
    const stroke = '1px solid color-mix(in srgb, ' + ink + ' 18%, transparent)'
    const css = [
      '.dsh-trash-dialog::backdrop{background:var(--dsw-alias-bg-mask-1,#0006)}',
      '.dsh-trash-dialog input::placeholder{color:' + muted + '}',
      '.dsh-trash button:not(:disabled):hover{background:var(--dsw-alias-interactive-bg-hover,' + soft + ')!important}',
      '.dsh-trash button[data-danger]:not(:disabled):hover{background:color-mix(in srgb,' + red + ' 11%,transparent)!important}',
      '.dsh-trash button[data-confirm]:not(:disabled):hover{background:#a8212e!important}',
      '.dsh-trash :is(input,button):focus-visible{outline:2px solid var(--dsw-alias-link,Highlight);outline-offset:2px}',
      '.dsh-trash button:disabled{cursor:not-allowed!important}'
    ].join('\n')
    const statuses = {
      active: ['运行中', '请等待任务结束后刷新。'],
      loaded: ['已加载', '请完全退出并重开 Harness，直接进入回收站，不要先打开此会话。'],
      held: ['被占用', '其他进程正在使用此会话，请在释放后刷新。'],
      linked: ['有关联会话', '其他会话或子任务仍依赖此记录，暂时无法彻底删除。'],
      unknown: ['状态未知', '未能确认记录完整且空闲，请刷新或检查本地文件。'],
      missing: ['未找到日志', '请检查会话存储目录。'],
      ready: ['空闲', '']
    }
    const date = value => new Date(value).toLocaleString('zh-CN', { hour12: false, year: 'numeric',
      month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    const btn = {
      border: stroke, borderRadius: 8, padding: '6px 12px', background: 'transparent',
      color: 'inherit', font: 'inherit', fontSize: 13, cursor: 'pointer', whiteSpace: 'nowrap'
    }
    function Icon() {
      return h('svg', { viewBox: '0 0 24 24', width: 18, height: 18, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
      h('path', { d: 'M3 6h18M9 6V3h6v3M5 6l1 14a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1l1-14M10 10v7M14 10v7' }))
    }
    function node(tag, text, styles = {}) {
      const el = document.createElement(tag)
      el.textContent = text
      Object.assign(el.style, styles)
      return el
    }
    let active
    function confirmAction(action, item, done) {
      if (active?.open) return
      const purge = action === 'purge'
      const dlg = active = node('dialog', '', {
        background: layer, color: ink, maxHeight: '90vh', overflowY: 'auto',
        width: 'min(428px, 92vw)', boxSizing: 'border-box', border: stroke, borderRadius: '16px',
        boxShadow: '0 14px 60px #0003', padding: '23px', margin: 'auto', fontSize: '14px', lineHeight: '1.6'
      })
      dlg.className = 'dsh-trash dsh-trash-dialog'
      dlg.setAttribute('aria-label', purge ? '彻底删除会话' : '移入回收站')
      const buttons = node('div', '', { display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '20px' })
      const cancel = node('button', '取消', btn)
      const confirm = node('button', purge ? '彻底删除' : '移入回收站', { ...btn, background: '#bd2c39', color: 'white' })
      confirm.dataset.confirm = 'true'
      const error = node('div', '', { color: red, marginTop: '8px', fontSize: '13px' })
      error.setAttribute('role', 'alert')
      dlg.append(node('div', purge ? '彻底删除此会话？' : '将会话移入回收站？', { fontSize: '18px', fontWeight: '600' }),
        node('div', title(item), { marginTop: '14px', overflowWrap: 'anywhere', fontWeight: '500' }),
        node('div', item.id, { color: muted, fontSize: '11px', overflowWrap: 'anywhere' }),
        node('div', purge
          ? '本机的会话日志及历史版本将永久删除，无法恢复。项目文件、独立附件和外部备份会保留。请输入“删除”确认。'
          : '会话将从侧栏移除，同时出现在「已归档」。可在「设置 → 会话回收站」恢复，或由你选择彻底删除。',
        { margin: '16px 0 8px', color: muted }))
      const input = node('input', '', { boxSizing: 'border-box', width: '100%', padding: '8px 10px', border: stroke,
        borderRadius: '8px', background: soft, color: ink, caretColor: ink, fontSize: '14px' })
      if (purge) {
        input.placeholder = '输入“删除”'
        input.setAttribute('aria-label', '输入删除以确认')
        input.autocomplete = 'off'
        dlg.append(input)
      }
      let busy = false, blocked = !purge
      function update() {
        confirm.disabled = busy || blocked || (purge && input.value !== '删除')
        confirm.style.opacity = confirm.disabled ? '0.45' : '1'
        confirm.style.cursor = confirm.disabled ? 'default' : 'pointer'
        cancel.disabled = busy
        input.disabled = busy
      }
      input.oninput = update
      update()
      cancel.onclick = () => dlg.close()
      dlg.oncancel = e => { if (busy) e.preventDefault() }
      dlg.onclose = () => dlg.remove()
      confirm.onclick = async () => {
        if (confirm.disabled || busy) return
        busy = true
        update()
        try {
          const result = await api({ action, id: item.id, title: item.title, ticket: item.ticket, confirmation: input.value })
          dlg.close()
          done(result)
        } catch (e) {
          error.textContent = e.message
          busy = false
          update()
        }
      }
      buttons.append(cancel, confirm)
      dlg.append(error, buttons)
      document.body.append(dlg)
      dlg.showModal()
      cancel.focus()
      if (!purge) {
        error.style.color = muted
        error.textContent = '正在检查任务状态…'
        api({ action: 'activity', id: item.id }).then(result => {
          blocked = result.active !== false
          error.textContent = blocked ? '任务运行中，请等任务结束后再移入。' : ''
        }).catch(() => {
          error.textContent = '无法确认任务状态，请关闭后重试。'
        }).finally(() => { error.style.color = red; update() })
      }
    }
    function Preview({ info }) {
      const body = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', marginTop: 3, userSelect: 'text' }
      const label = { fontSize: 12, fontWeight: 600, color: muted }
      const style = { padding: '12px 14px', background: soft, borderRadius: 10, lineHeight: 1.65, fontSize: 13 }
      if (!info.data) return h('div', { style, role: 'status' }, info.error || '正在读取会话…')
      const { project, updatedAt, question, answer } = info.data
      return h('div', { style, 'aria-label': '会话预览' },
        h('div', { style: { ...label, ...body, margin: 0 } }, project + ' · 最后更新 ' + date(updatedAt)),
        h('div', { style: { ...label, marginTop: 10 } }, '你'),
        h('div', { style: body }, question || '暂无可预览的文字。'),
        question && h('div', { style: { ...label, marginTop: 10 } }, '助手'),
        question && h('div', { style: body }, answer || '本轮暂无可预览的回复。'))
    }
    function Settings() {
      const [items, setItems] = React.useState(null)
      const [note, setNote] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [failed, setFailed] = React.useState(false)
      const [info, setInfo] = React.useState(null)
      const state = React.useRef({ generation: 0, opened: null, hasRows: false, pending: false }).current
      function closePreview() {
        state.opened = null
        setInfo(null)
      }
      async function show(item) {
        if (state.opened?.ticket === item.ticket) return closePreview()
        const request = { ticket: item.ticket }
        state.opened = request
        setInfo(request)
        try {
          const result = await api({ action: 'preview', id: item.id, ticket: item.ticket })
          if (state.opened === request) setInfo({ ...request, data: result.preview })
        } catch (e) {
          if (state.opened === request) setInfo({ ...request, error: '暂时无法预览，请刷新后重试。' })
        }
      }
      async function reload(message = '', background = false) {
        if (background && (state.pending || !state.hasRows || document.hidden || active?.open)) return
        const gen = ++state.generation
        state.pending = true
        if (!background) setBusy(true)
        try {
          const result = await api({ action: 'list' })
          if (gen !== state.generation) return
          state.hasRows = result.items.length > 0
          if (!background || !result.items.some(i => i.ticket === state.opened?.ticket && !i.deleted)) closePreview()
          setItems(result.items)
          setFailed(false)
          if (!background || state.refreshError) setNote(message)
          state.refreshError = false
        } catch (e) {
          if (gen !== state.generation) return
          setFailed(true)
          state.refreshError = true
          setNote(e.message)
        } finally {
          if (gen === state.generation) { state.pending = false; setBusy(false) }
        }
      }
      React.useEffect(() => {
        reload()
        const refresh = () => reload('', true)
        const timer = setInterval(refresh, 20000)
        window.addEventListener('focus', refresh)
        return () => {
          state.generation++
          state.opened = null
          clearInterval(timer)
          window.removeEventListener('focus', refresh)
        }
      }, [])
      async function restore(item) {
        state.generation++
        state.pending = true
        setBusy(true)
        try { await reload((await api({ action: 'restore', id: item.id, ticket: item.ticket })).message) }
        catch (e) { state.pending = false; setFailed(true); setNote(e.message); setBusy(false) }
      }
      const row = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }
      const button = (text, onClick, danger = false, disabled = false, extra = {}) =>
        h('button', { type: 'button', disabled: busy || disabled, 'data-danger': danger ? 'true' : undefined,
          style: { ...btn, color: disabled ? muted : danger ? red : ink, opacity: busy || disabled ? 0.65 : 1 },
          onClick, ...extra }, text)
      function itemRow(item) {
        const [badge, reason] = statuses[item.status] || statuses.unknown
        const blocked = failed || item.status !== 'ready'
        const expanded = info?.ticket === item.ticket
        const detail = 'trash-reason-' + item.ticket
        return h('div', { key: item.ticket, style: { borderTop: stroke, padding: '16px 0', display: 'grid', gap: 10, gridTemplateColumns: 'minmax(0,1fr)' } },
          h('div', { style: row },
            h('div', { title: item.id, style: { fontWeight: 600, flex: '1 1 160px', overflowWrap: 'anywhere' } },
              item.deleted ? '清理残留索引' : title(item)),
            h('span', { style: { fontSize: 12, fontWeight: 500, color: blocked ? ink : muted, background: soft,
              padding: '2px 9px', borderRadius: 12 } }, failed ? '待刷新' : badge)),
          h('div', { style: { ...row, justifyContent: 'space-between' } },
            h('span', { style: { fontSize: 12, color: muted }, title: item.id },
              date(item.movedAt) + ' 移入 · ' + item.id.slice(-8) + (item.pinned ? ' · 原已置顶' : '')),
            h('div', { style: row },
              !item.deleted && button(expanded ? '收起' : '预览', () => show(item), false, item.status === 'missing', { 'aria-expanded': expanded }),
              !item.deleted && button('恢复', () => restore(item), false, item.status === 'missing'),
              button(item.deleted ? '重试清理' : '彻底删除…', () => confirmAction('purge', item, result => reload(result.message)), true, blocked,
                blocked ? { 'aria-describedby': detail } : {}))),
          blocked && h('div', { id: detail, style: { fontSize: 12, color: muted } }, failed ? '请刷新状态后再操作。' : reason),
          expanded && !item.deleted && h(Preview, { info }))
      }
      return h('section', { className: 'dsh-trash', style: { padding: '12px 0', color: ink, fontSize: 14, lineHeight: 1.6 } },
        h('div', { style: row }, h(Icon), h('strong', { style: { flex: 1, fontSize: 16 } },
          '会话回收站' + (items?.length ? ' · ' + items.length : '')), button('刷新', () => reload())),
        h('p', { style: { color: muted, fontSize: 13, margin: '10px 0 18px' } },
          '右键会话，选择「删除会话…」即可移入。回收站不会自动清空，普通归档不会出现在这里。'),
        note && h('div', { role: 'status', style: { color: failed ? red : ink, marginBottom: 10 } }, note),
        items === null && busy && '正在读取…',
        items?.length === 0 && h('div', { style: { border: stroke, borderRadius: 12, textAlign: 'center', color: muted, padding: 35 } }, '回收站是空的'),
        items?.map(itemRow))
    }
    return {
      inject: ['slots', 'contextMenus', 'workspaces', 'remoteAccess', 'uiWorkspace'],
      apply(ctx) {
        ctx.effect(() => {
          const styles = document.createElement('style')
          styles.textContent = css
          document.head.append(styles)
          return () => { styles.remove(); active?.close() }
        }, 'dsh-session-trash: theme')
        const key = 'local-session-trash'
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: key, order: 101, label: () => '会话回收站'
        }, Settings))
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon', id: key
        }, Icon))
        const access = id => ctx.remoteAccess.source('session', id, 'workspace/archiveSession')
        ctx.effect(() => ctx.contextMenus.register({
          id: 'session.local-trash', target: 'session', order: 700,
          observe: ({ sessionId }) => [ctx.workspaces.list, access(sessionId)],
          resolve: ({ sessionId, displayTitle }) => {
            if (!/^session-[a-f0-9-]{36}$/.test(sessionId) || !access(sessionId).getSnapshot() ||
              ctx.workspaces.list.getSnapshot().archivedSessionIds.includes(sessionId)) return []
            return [{ id: key, label: '删除会话…', icon: { key: 'workspace.delete' }, afterContent: true, separatorBefore: true,
              run: () => confirmAction('move', { id: sessionId, title: displayTitle }, () => {
                if (ctx.uiWorkspace.mainReference?.sessionId === sessionId) ctx.uiWorkspace.clearMain()
              }) }]
          }
        }), 'dsh-session-trash: session menu')
      }
    }
  }
})
