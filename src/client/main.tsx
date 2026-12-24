import React from 'react';
import ReactDOM from 'react-dom/client';

const root = ReactDOM.createRoot(document.getElementById('root')!);
const setupPage = /^\/(?:(?:en-us|zh-cn)\/)?setup\/?$/.test(location.pathname);

if (setupPage) {
    const { default: Setup } = await import('./Setup');
    root.render(<React.StrictMode><Setup /></React.StrictMode>);
} else {
    const { default: App } = await import('./App');
    root.render(<React.StrictMode><App /></React.StrictMode>);
}
