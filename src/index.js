// src/index.js
import React from 'react'
import ReactDOM from 'react-dom/client'
import { registerSW } from './registerSW'

const root = ReactDOM.createRoot(document.getElementById('root'))

// REACT_APP_DEMO=1 — демо кабинета клиента без сервера (npm run demo)
if (process.env.REACT_APP_DEMO === '1') {
  const DemoApp = require('./coaching/demo').default
  root.render(<DemoApp />)
} else {
  const App = require('./App').default
  root.render(<React.StrictMode><App /></React.StrictMode>)
  registerSW()
}
