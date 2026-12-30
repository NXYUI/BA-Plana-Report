// 가장 먼저: http로 열렸으면 https로
import './https'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import 'pretendard/dist/web/variable/pretendardvariable.css'
import './styles/theme.css'
import './styles/global.css'
import './styles/app.css'
import { AppProvider } from './lib/store'
import { App } from './App'
import { applyCachedTheme } from './lib/theme'

applyCachedTheme()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppProvider>
      <App />
    </AppProvider>
  </StrictMode>,
)
