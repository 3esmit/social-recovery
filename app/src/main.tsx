import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import '@fontsource/inter/400.css'
import '@fontsource/inter/600.css'
import '@fontsource/inter/700.css'
import '@fontsource/playfair-display/400.css'
import '@fontsource/playfair-display/700.css'
import '@fontsource/cascadia-mono/400.css'
import '@fontsource/cascadia-mono/600.css'
import '@fontsource/cascadia-mono/700.css'
import './style.css'

const root = document.getElementById('root')
if (!root) throw new Error('Missing app root.')
createRoot(root).render(<StrictMode><App/></StrictMode>)
