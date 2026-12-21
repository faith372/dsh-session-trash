// Offline, synthetic DOM smoke test. Mimic only the slots and hooks needed by this plugin.
const { chromium } = require('playwright')
const path = require('node:path')
const assert = require('node:assert/strict')

async function test() {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', headless: true })
  try {
    const p = await browser.newPage()
    p.setDefaultTimeout(3500)
    await p.route('**/*', route => route.abort())
    await p.setContent('<html lang="zh"><body><main></main></body></html>')
    await p.addStyleTag({content: `
      body {margin:0; font-family:"Microsoft YaHei",sans-serif; color-scheme:light; --dsw-alias-bg-layer-1:#fff;
        --dsw-alias-label-primary:#20242b; --dsw-alias-label-secondary:#606774; --dsw-alias-label-error:#b42731;
        background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}
      body.dark{color-scheme:dark; --dsw-alias-bg-layer-1:#202124; --dsw-alias-label-primary:#f3f4f6;
        --dsw-alias-label-secondary:#b8bec9; --dsw-alias-label-error:#ff9696}
      main{width:536px;max-width:calc(100vw - 40px);padding:12px 20px}
    `})
    await p.evaluate(() => {
      let state = [], index, settings, first = true, data = []
      const render = () => { index = 0; document.querySelector('main').replaceChildren(settings()) }
      const React = {
        useRef(value) {
          const n = index++
          return state[n] ||= {current: value}
        },
        useState(value) {
          const n = index++
          if (!(n in state)) state[n] = value
          return [state[n], v => { state[n] = v; queueMicrotask(render) }]
        },
        useEffect(run) { if (first) { first = false; queueMicrotask(run) } },
        createElement(tag, props, ...children) {
          if (typeof tag === 'function') return tag(props)
          const el = document.createElement(tag)
          for (const [k, v] of Object.entries(props || {})) {
            if (k === 'style') {
              for (const [prop, value] of Object.entries(v)) {
                el.style[prop] = typeof value === 'number' && !['flex','opacity','lineHeight','fontWeight'].includes(prop)
                  ? value + 'px' : value
              }
            }
            else if (k === 'onClick') el.onclick = v
            else if (k === 'className') el.className = v
            else if (v !== undefined) el.setAttribute(k, String(v))
          }
          if (tag === 'button') el.disabled = !!props?.disabled
          el.append(...children.flat().filter(v => v != null && v !== false))
          return el
        }
      }
      window.calls = []
      window.fetch = async (url, options) => {
        const request = JSON.parse(options.body)
        const {action, id, title, confirmation, ticket} = request
        if (action === 'activity') return Response.json({active: !!window.running})
        if (action === 'list') return Response.json({items: data.map(row=>({...row,status:window.occupancy || 'ready'}))})
        if (action === 'preview') {
          if (ticket !== 'test-ticket') throw Error('ticket')
          return Response.json({preview:{project:'示例项目',updatedAt:Date.now()-120000,
            question:'请帮我检查报告的图表编号。',answer:'图表已按正文顺序核对，附录中的两张表需要单独编号。'}})
        }
        if (action === 'move') data = [{id, title, ticket: 'test-ticket', movedAt: Date.now()}]
        else {
          if (ticket !== 'test-ticket' || (action === 'purge' && confirmation !== '删除')) throw Error('confirmation')
          data = []
        }
        calls.push(action)
        return Response.json({message:'ok'})
      }
      const ctx = {
        effect: f => f(), slots: { inject: (key, f) => f(), register: (meta, component) => {
          if (meta.name === 'settings.section') {
            if (meta.label() !== '会话回收站') throw Error('Incorrect settings label')
            settings = component
          }
        } },
        contextMenus: { register: menu => {
          window.openMove = () => {
            const [item] = menu.resolve({
              sessionId: 'session-00000000-0000-0000-0000-000000000001', displayTitle: window.demo || '<img src=x>测试'
            })
            if (item.icon?.key !== 'workspace.delete') throw Error('Missing native trash icon')
            if (item.label !== '删除会话…') throw Error('Incorrect session menu label')
            item.run()
          }
        } },
        remoteAccess: { source: () => ({ getSnapshot: () => true }) },
        workspaces: { list: { getSnapshot: () => ({archivedSessionIds: []}) } }, uiWorkspace: {}
      }
      window.__ModuleLoader__ = {load: m => { m.factory(() => React).apply(ctx);render() }}
    })
    await p.addScriptTag({ path: path.join(__dirname, '../client.js') })
    const button = name => p.getByRole('button', {name,exact:true})
    await p.getByText('回收站是空的').waitFor()
    await p.evaluate(() => openMove())
    await p.getByText('将会话移入回收站？', {exact: true}).waitFor()
    assert.equal(await p.evaluate(() => document.activeElement.textContent),'取消')
    await p.keyboard.press('Escape')
    assert.deepEqual(await p.evaluate(() => calls), [])
    await p.evaluate(() => {window.running=true;openMove()})
    await p.getByText('任务运行中，请等任务结束后再移入。').waitFor()
    assert.ok(await button('移入回收站').isDisabled())
    await button('取消').click()
    await p.evaluate(() => {window.running=false;window.demo='报告图表编号核对'})
    for (const action of ['restore','purge']) {
      await p.evaluate(() => openMove())
      assert.equal(await p.locator('img').count(), 0)
      await button('移入回收站').click()
      await button('刷新').click()
      if (action === 'restore') {
        for (const status of ['active','linked','loaded','missing','unknown','held']) {
          await p.evaluate(s=>{window.occupancy=s},status)
          await button('刷新').click()
          const badge = {active:'运行中',linked:'有关联会话',loaded:'已加载',missing:'未找到日志',unknown:'状态未知',held:'被占用'}[status]
          await p.getByText(badge, {exact:true}).waitFor()
          await p.waitForFunction(()=>Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='刷新' && !b.disabled))
          assert.ok(await button('彻底删除…').isDisabled())
          assert.equal(await button('恢复').isDisabled(),status==='missing')
        }
        await button('预览').click()
        await p.getByText('请帮我检查报告的图表编号。').waitFor()
        for (const theme of ['light','dark']) {
          await p.evaluate(theme=>{ document.body.className=theme },theme)
          assert.equal(await p.locator('section').evaluate(el=>getComputedStyle(el).color),
            theme==='dark'?'rgb(243, 244, 246)':'rgb(32, 36, 43)')
          if (process.env.TRASH_DEMO) await p.locator('main').screenshot({path:path.join(process.env.TRASH_DEMO,'trash-'+theme+'.png')})
        }
        await p.setViewportSize({width:350,height:650})
        assert.ok(await p.evaluate(()=>document.body.scrollWidth<=350))
        await button('收起').click()
        await p.setViewportSize({width:900,height:700})
        await button('恢复').click()
      }
      else {
        await p.evaluate(()=>{window.occupancy='ready'})
        await button('刷新').click()
        await button('彻底删除…').click()
        await p.getByText('彻底删除此会话？', {exact: true}).waitFor()
        assert.equal(await p.locator('dialog').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(32, 33, 36)')
        assert.ok(await button('彻底删除').isDisabled())
        await p.locator('dialog input').fill('删')
        assert.ok(await button('彻底删除').isDisabled())
        await p.locator('dialog input').fill('删除')
        await button('彻底删除').click()
      }
      await p.getByText('回收站是空的').waitFor()
    }
    assert.deepEqual(await p.evaluate(() => calls),['move','restore','move','purge'])
    console.log('PASS: cancel, escaped title, move, restore, typed confirmation, purge')
  } finally { await browser.close() }
}
test().catch(e => {console.error(e);process.exitCode = 1})
