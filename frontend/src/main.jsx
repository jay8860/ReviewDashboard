import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { ToastProvider } from './components/Toast.jsx'
import { newDesignAddress, prefersNewDesign } from './utils/design'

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
