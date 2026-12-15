import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// The type styles' fonts, bundled with the app: no third-party requests, nothing
// blocking the first paint. Each @font-face is fetched only when the active
// type style (and the characters on screen) use it.
import '@fontsource-variable/source-sans-3'
import '@fontsource-variable/newsreader/opsz.css'
import '@fontsource-variable/inter/opsz.css'
import '@fontsource-variable/figtree'
import '@fontsource-variable/ibm-plex-sans'
import '@fontsource/ibm-plex-mono/400.css'
import '@fontsource/ibm-plex-mono/500.css'
import './index.css'
import App from './App'
import { ErrorBoundary } from './components/common/ErrorBoundary'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* Anything a view's own boundary doesn't catch: a message, not a blank page. */}
    <ErrorBoundary fallbackTitle="Folio ran into a problem">
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
