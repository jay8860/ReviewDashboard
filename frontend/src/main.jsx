import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { ToastProvider } from './components/Toast.jsx'
import { newDesignAddress, prefersNewDesign } from './utils/design'

// A page left open during an update asks for files that no longer exist: load the current ones, once.
window.addEventListener('vite:preloadError', (event) => {
  const last = Number(sessionStorage.getItem('reloadedAt') || 0)
  if (Date.now() - last < 30000) return
  event.preventDefault()
  sessionStorage.setItem('reloadedAt', String(Date.now()))
  window.location.reload()
})

if (prefersNewDesign() && window.location.pathname !== '/reset-password') {
  window.location.replace(newDesignAddress(window.location.pathname))
} else {
  createRoot(document.getElementById('root')).render(
    <StrictMode>
      <ToastProvider>
        <App />
      </ToastProvider>
    </StrictMode>,
  )
}
