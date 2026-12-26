import { DeviceAppearance } from '@legioncode/client-ui'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { restoreCloudThreadAfterSignIn } from './hooks/useCloudThreadLink'
import App from './App.tsx'
import { WebErrorBoundary } from './components/startup/WebErrorBoundary.tsx'
import { validateEndpointConfig } from './lib/platform-endpoints.js'
import 'xterm/css/xterm.css' // Import xterm.css for terminal styling

validateEndpointConfig()
restoreCloudThreadAfterSignIn()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <WebErrorBoundary>
      <DeviceAppearance><App /></DeviceAppearance>
    </WebErrorBoundary>
  </StrictMode>,
)
