import React from 'react';
import ReactDOM from 'react-dom/client';

const root = ReactDOM.createRoot(document.getElementById('root')!);
const setupPage = /^\/(?:(?:en-us|zh-cn)\/)?setup\/?$/.test(location.pathname);

if (setupPage) {
    const { default: Setup } = await import('./Setup');
    root.render(<React.StrictMode><Setup /></React.StrictMode>);
} else {
    const [{ BrowserRouter }, { default: App }, { DataProvider }, { FeedbackProvider }, { i18nReady }] = await Promise.all([
        import('react-router-dom'), import('./App'), import('./data'), import('./feedback'), import('./i18n'),
    ]);
    await i18nReady;
    root.render(
        <React.StrictMode>
            <DataProvider><BrowserRouter>
                <FeedbackProvider><App /></FeedbackProvider>
            </BrowserRouter></DataProvider>
        </React.StrictMode>,
    );
}
