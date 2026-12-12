import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { APP_ICON } from './lib/icon.js';
import './styles.css';

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

const favicon = document.createElement('link');
favicon.rel = 'icon';
favicon.href = APP_ICON;
document.head.appendChild(favicon);
