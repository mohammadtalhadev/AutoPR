import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import 'lenis/dist/lenis.css'
import './index.css'
import './components/motion/motion.css'
import App from './App.tsx'
import ScrollTopButton from './components/motion/ScrollTopButton'
import PageScrollbar from './components/motion/PageScrollbar'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
      <ScrollTopButton />
      <PageScrollbar />
    </BrowserRouter>
  </StrictMode>,
)
