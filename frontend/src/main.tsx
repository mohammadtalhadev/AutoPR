import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { QueryClientProvider } from '@tanstack/react-query'
import 'lenis/dist/lenis.css'
import '@/styles/index.css'
import '@/components/motion/motion.css'
import App from '@/app/App'
import { queryClient } from '@/app/queryClient'
import ScrollTopButton from '@/components/motion/ScrollTopButton'
import PageScrollbar from '@/components/motion/PageScrollbar'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
        <ScrollTopButton />
        <PageScrollbar />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
)
