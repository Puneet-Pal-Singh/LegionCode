import { DeviceAppearance } from '@legioncode/client-ui'
import { windowZoomFactor } from '@legioncode/client-ui/scale'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { WebErrorBoundary } from './components/startup/WebErrorBoundary.tsx'
import { validateEndpointConfig } from './lib/platform-endpoints.js'
import 'xterm/css/xterm.css' // Import xterm.css for terminal styling

validateEndpointConfig()

// Match Electron's default zoom across the workspace and body portals.
// Browser zoom and the user's interface size remain independent.
document.documentElement.style.zoom = String(windowZoomFactor(100))

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <WebErrorBoundary>
      <DeviceAppearance><App /></DeviceAppearance>
    </WebErrorBoundary>
  </StrictMode>,
)
