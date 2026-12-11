import { useSyncExternalStore } from 'react'

const routes = new Set(['/', '/guardian', '/owner', '/owner/setup', '/owner/status', '/owner/recover'])

export function routePath(path: string) {
  return path.replace(/\/+$/, '') || '/'
}

// Only intercept same-origin anchor clicks on our own pages. Keep modifier keys, downloads,
// external links and native editing controls under the browser's control.
function subscribe(listener: () => void) {
  function click(event: MouseEvent) {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null
    if (!link || link.hasAttribute('download') || (link.target && link.target !== '_self')) return
    const url = new URL(link.href)
    if (url.origin !== location.origin || !routes.has(routePath(url.pathname))) return
    if (link.getAttribute('href')?.startsWith('#')) return
    event.preventDefault()
    if (url.href === location.href) return
    const previous = location.href
    const hashChanged = location.hash !== url.hash
    history.pushState(null, '', url)
    listener()
    if (hashChanged) window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL: previous, newURL: url.href }))
  }
  document.addEventListener('click', click)
  window.addEventListener('popstate', listener)
  return () => {
    document.removeEventListener('click', click)
    window.removeEventListener('popstate', listener)
  }
}

export function useRoute() {
  return useSyncExternalStore(subscribe, () => location.pathname + location.search)
}
