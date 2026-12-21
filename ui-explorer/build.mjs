import {build} from 'vite';
import path from 'node:path';
import {viteConfig,workbenchRoot,localRoot} from './config.mjs';
await build({...viteConfig(),cacheDir:path.join(localRoot,'build-vite-cache'),build:{outDir:path.join(localRoot,'build'),emptyOutDir:false,copyPublicDir:false,rollupOptions:{input:{explorer:path.join(workbenchRoot,'ui-explorer/index.html'),preview:path.join(workbenchRoot,'ui-explorer/preview.html')}}}});
