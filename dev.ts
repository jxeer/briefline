// Dev entry point: the Express API plus Vite's dev middleware for HMR.
//
// Vite (and the rolldown native bindings it pulls in) is imported ONLY
// here. server.ts and api/index.ts must never import Vite: the Vercel
// builder traces the function's import graph, so a Vite import from
// server.ts drags the whole Vite toolchain into the serverless bundle,
// where it dies at runtime on a missing native binding.
//
// Production:  npm start   ->  server.ts (Express + ./dist)
// Vercel:      api/index.ts (Express, no client bundle)
import { createServer as createViteServer } from 'vite';

import { createApp } from './server.ts';

const app = await createApp();

const vite = await createViteServer({
  server: { middlewareMode: true },
  appType: 'spa',
});
app.use(vite.middlewares);

const PORT = Number(process.env.PORT || 3000);
app.listen(PORT, '0.0.0.0', () => {
  console.log('Briefline dev server listening on http://0.0.0.0:' + PORT);
});
