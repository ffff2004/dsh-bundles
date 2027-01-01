window.__ModuleLoader__.load({
  id: '@ffff2004-dsh-packages/code-server',
  factory(require) {
    const { createElement: h, Fragment, useLayoutEffect, useRef, useSyncExternalStore } = require('react')
    const { Button, MenuItemButton } = require('@deepseek-ai/dsh-client-ui-primitives')
    const id = '@ffff2004-dsh-packages/code-server'
    const kind = 'code-server'
    const locale = 'workspaceCodeServer'
    const en = {
      build: 'Unrecognized code-server build. Use an official release.',
      missing: 'This session has no workspace.', unsupported: 'Code requires a browser with Element.moveBefore support.',
      starting: 'Starting code-server…', failed: 'Could not start code-server.', executable: 'code-server executable not found',
      retry: 'Retry', show: 'Show here', open: 'Open IDE', reload: 'Reload IDE', restart: 'Retry starting service',
      confirmReload: 'Reload the IDE for this workspace? Unsaved changes may be lost.',
      destroy: 'Destroy instance', confirm: 'Destroy the IDE instance for this workspace? Unsaved changes may be lost.',
    }
    const zh = {
      build: '无法识别 code-server 构建，请使用官方发行版。',
      missing: '此会话不属于任何工作区。', unsupported: 'Code 需要支持 Element.moveBefore 的浏览器。',
      starting: '正在启动 code-server…', failed: '无法启动 code-server。', executable: '找不到 code-server 可执行文件',
      retry: '重试', show: '在此显示', open: '打开 IDE', reload: '重新加载 IDE', restart: '重试启动服务',
      confirmReload: '重新加载此工作区的 IDE？未保存的更改可能会丢失。',
      destroy: '销毁实例', confirm: '销毁此工作区的 IDE 实例？未保存的更改可能会丢失。',
    }

    // The workspace owns the browsing context. Tabs only lend it a socket while visible.
    function createInstances() {
      const entries = new Map()
      const listeners = new Set()
      let parking
      function subscribe(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      }
      function publish(entry) {
        const owner = entry.sockets.at(-1)
        const destination = owner ?? parking
        const { frame, request, error } = entry
        if (frame && destination && frame.parentNode !== destination) {
          if (frame.parentNode) destination.moveBefore(frame, null)
          else destination.append(frame)
        }
        entry.snapshot = { owner, live: Boolean(frame), pending: Boolean(request), error }
        for (const listener of listeners) listener()
      }

      async function start(entry, path) {
        if (entry.request) return
        const request = new AbortController()
        entry.request = request
        entry.error = null
        publish(entry)
        try {
          const response = await fetch('code-server/_dsh/start', { cache: 'no-store', signal: request.signal })
          if (response.status !== 204) {
            const detail = response.status === 503 && (await response.json()).error
            if (!request.signal.aborted) entry.error = typeof detail === 'string' && detail ? detail : en.failed
          } else if (!request.signal.aborted && !entry.frame) {
            const frame = document.createElement('iframe')
            frame.title = 'Code'
            frame.style.cssText = 'display:block;width:100%;height:100%;border:0'
            frame.src = `code-server/?folder=${encodeURIComponent(path)}`
            entry.frame = frame
          }
        } catch {
          if (!request.signal.aborted) entry.error = en.failed
        } finally {
          if (!request.signal.aborted) {
            entry.request = null
            publish(entry)
          }
        }
      }

      function destroy(entry) {
        entry.request?.abort()
        entry.frame?.remove()
        entry.frame = entry.request = entry.error = null
        publish(entry)
      }
      function show(entry, socket) {
        entry.sockets = entry.sockets.filter(node => node !== socket)
        entry.sockets.push(socket)
        publish(entry)
      }
      return {
        useInstance(workspaceId) {
          return useSyncExternalStore(subscribe, () => entries.get(workspaceId)?.snapshot)
        },
        setParking(node) {
          parking = node
          if (node) for (const entry of entries.values()) publish(entry)
        },
        prune(items) {
          const ids = new Set(items.map(item => item.workspaceId))
          for (const [key, entry] of entries) {
            if (ids.has(key)) continue
            entries.delete(key)
            destroy(entry)
          }
        },
        attach({ workspaceId, path }, socket) {
          let entry = entries.get(workspaceId)
          if (entry) show(entry, socket)
          else {
            entry = { sockets: [socket] }
            entries.set(workspaceId, entry)
            start(entry, path)
          }
          // Layout cleanup runs before React disconnects the socket's ancestors.
          return () => {
            entry.sockets = entry.sockets.filter(node => node !== socket)
            publish(entry)
          }
        },
        show(workspaceId, socket) { show(entries.get(workspaceId), socket) },
        start({ workspaceId, path }) { start(entries.get(workspaceId), path) },
        reload(workspaceId) {
          const frame = entries.get(workspaceId)?.frame
          if (frame) frame.src = frame.src
        },
        destroy(workspaceId) { destroy(entries.get(workspaceId)) },
      }
    }

    function useWorkspace({ useWorkspaces, sessionId }) {
      return useWorkspaces(state => state.items.find(item => item.sessionIds.includes(sessionId)))
    }

    return {
      inject: ['locale', 'slots', 'sidebarRightTabs'],
      apply(ctx) {
        const instances = createInstances()
        const supported = typeof Element.prototype.moveBefore === 'function'
        function Parking({ useWorkspaces }) {
          const { items, phase } = useWorkspaces(state => state)
          useLayoutEffect(() => { if (phase === 'ready') instances.prune(items) }, [items, phase])
          return h('div', { hidden: true, ref: instances.setParking })
        }
        function Body(props) {
          const { t, useTabInfo } = props
          const workspace = useWorkspace(props)
          const workspaceId = workspace?.workspaceId
          const { tab } = useTabInfo()
          const socket = useRef(null)
          const state = instances.useInstance(workspaceId)
          useLayoutEffect(() => {
            if (supported && workspaceId && tab.visible) return instances.attach(workspace, socket.current)
          }, [workspaceId, tab.visible, tab.signal])

          const action = (key, onClick) => h(Button, { variant: 'outline', size: 'sm', onClick }, t(key))
          function status() {
            if (!supported) return t('unsupported')
            if (!workspaceId) return t('missing')
            if (!state || !tab.visible) return null
            if (state.owner !== socket.current) return action('show', () => instances.show(workspaceId, socket.current))
            if (state.pending) return t('starting')
            if (state.error) {
              let message = state.error
              if (message === en.executable) message = t('executable')
              if (message === en.build) message = t('build')
              if (message === en.failed || message === 'code-server failed to start') message = t('failed')
              return h(Fragment, null, h('span', { role: 'alert' }, message), action('retry', () => instances.start(workspace)))
            }
            if (!state.live) return action('open', () => instances.start(workspace))
            return null
          }
          const notice = status()
          const displaying = state?.live && state.owner === socket.current
          return h('div', { style: { display: 'flex', flexDirection: 'column', height: '100%' } },
            h('div', { ref: socket, style: { minHeight: 0, flex: displaying ? 1 : 'none' } }),
            notice && h('div', { style: { margin: 'auto', padding: 12, textAlign: 'center', display: 'grid', justifyItems: 'center', gap: 8 } }, notice))
        }

        function Menu(props) {
          const { tab, dismiss, t } = props
          const workspace = useWorkspace(props)
          const workspaceId = workspace?.workspaceId
          const state = instances.useInstance(workspaceId)
          if (tab.kind !== kind || !state || !supported) return null
          const item = (key, disabled, run) => h(MenuItemButton, {
            disabled, danger: key === 'destroy', separatorBefore: key === 'reload',
            onSelect() { dismiss(); run() },
          }, t(key))
          return h(Fragment, null,
            item('reload', !state.live, () => {
              if (window.confirm(t('confirmReload'))) instances.reload(workspaceId)
            }),
            item('restart', state.pending || (!state.live && !state.error), () => instances.start(workspace)),
            item('destroy', !state.live && !state.pending, () => {
              if (window.confirm(t('confirm'))) instances.destroy(workspaceId)
            }))
        }

        ctx.effect(() => () => instances.prune([]))
        ctx.effect(() => ctx.locale.register(locale, { en, zh }))
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id, kind, title: () => 'Code', keepMounted: true,
          guide: [{ id: 'open', order: 40, title: () => 'Code' }],
        }))
        function register(name, options, component) {
          ctx.effect(() => ctx.slots.inject(name, () => ctx.slots.register({ name, ...options }, component)))
        }
        register('shell.overlay', { id }, Parking)
        register('sidebar.right.pane.tab', { key: id, locale }, Body)
        register('sidebar.right.tab.menu.item', { id, locale }, Menu)
      },
    }
  },
})
