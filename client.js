/**
 * Native Plugins-page action for Git-index copies of dsh-ctf-mode.
 * It never appears for npm installs (DSH already draws that update button)
 * and it performs no update logic itself: the package Host exposes the native
 * pluginMarket decision, and apply calls native pluginManager.updateBundle.
 */
window.__ModuleLoader__.load({
  id: 'dsh-ctf-mode',
  factory(require) {
    const React = require('react')
    const { useCallback, useEffect, useRef, useState } = React
    const STATUS = '/__ctf-mode-github-update/status'
    const APPLY = '/__ctf-mode-github-update/apply'
    const buttonStyle = {
      display: 'inline-flex', alignItems: 'center', gap: '6px', minHeight: '36px',
      padding: '0 14px', borderRadius: '10px', font: 'inherit', fontWeight: '600',
      cursor: 'pointer', color: 'var(--dsw-alias-label-primary, currentColor)',
      background: 'var(--dsw-alias-bg-l3, transparent)',
      border: '1px solid var(--dsw-alias-border-l2, currentColor)',
    }
    const noteStyle = { fontSize: '12px', color: 'var(--dsw-alias-label-secondary, currentColor)' }

    function GithubDetailUpdate({ subject }) {
      const target = subject?.kind === 'bundle' && subject?.pkg?.name === 'dsh-ctf-mode'
      const [status, setStatus] = useState({ phase: 'idle' })
      const [apply, setApply] = useState({ phase: 'idle' })
      const busy = useRef(false)

      const refresh = useCallback(async (signal) => {
        if (!target) return
        try {
          const response = await fetch(STATUS, { credentials: 'same-origin', cache: 'no-store', signal })
          const value = await response.json()
          if (!response.ok) throw new Error(value.error || `HTTP ${response.status}`)
          setStatus({ phase: 'ready', value })
        } catch (error) {
          if (error?.name !== 'AbortError') setStatus({ phase: 'error', error: String(error?.message || error) })
        }
      }, [target])

      useEffect(() => {
        if (!target) return undefined
        const controller = new AbortController()
        void refresh(controller.signal)
        const timer = setInterval(() => { if (!busy.current) void refresh(controller.signal) }, 5 * 60 * 1000)
        const focus = () => { if (!busy.current) void refresh(controller.signal) }
        window.addEventListener('focus', focus)
        return () => { controller.abort(); clearInterval(timer); window.removeEventListener('focus', focus) }
      }, [target, refresh])

      const run = useCallback(async () => {
        const value = status.value
        if (!value?.available || busy.current) return
        busy.current = true
        setApply({ phase: 'running', version: value.version })
        try {
          const response = await fetch(APPLY, {
            method: 'POST', credentials: 'same-origin', cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ version: value.version, spec: value.spec }),
          })
          const result = await response.json()
          if (!response.ok || !result.ok) throw new Error(result.error || `HTTP ${response.status}`)
          setApply({ phase: 'done', version: value.version, application: result.application })
          setStatus({ phase: 'idle' })
        } catch (error) {
          busy.current = false
          setApply({ phase: 'error', error: String(error?.message || error).slice(0, 400) })
        }
      }, [status])

      if (!target) return null
      if (apply.phase === 'running') return React.createElement('button', { type: 'button', disabled: true, style: { ...buttonStyle, cursor: 'wait', opacity: 0.7 }, 'data-ctf-github-update-running': apply.version }, `正在更新到 v${apply.version}…`)
      if (apply.phase === 'done') return React.createElement('span', { role: 'status', style: noteStyle, 'data-ctf-github-update-done': apply.version }, apply.application === 'restart-required' ? `已安装 v${apply.version}，重启 DSH 生效` : `已更新到 v${apply.version}`)
      if (apply.phase === 'error') return React.createElement('span', { role: 'alert', title: apply.error, style: { ...noteStyle, color: 'var(--dsw-alias-label-error, currentColor)' } }, `更新失败：${apply.error.slice(0, 100)}`)
      const value = status.phase === 'ready' ? status.value : undefined
      if (!value?.applicable || !value.available) return null
      return React.createElement('button', {
        type: 'button', onClick: run, style: buttonStyle,
        'aria-label': `更新 dsh-ctf-mode 到 v${value.version}`,
        'data-ctf-github-update': value.version,
        title: `原生插件索引更新：${value.installedVersion} → ${value.version}`,
      }, `更新到 v${value.version}`)
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('plugins.detail.actions', () => ctx.slots.register({
          name: 'plugins.detail.actions', id: 'ctf-mode-github-update', order: 9,
        }, GithubDetailUpdate))
      },
    }
  },
})
