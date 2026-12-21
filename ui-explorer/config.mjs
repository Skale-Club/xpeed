import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import tailwind from 'tailwindcss';
import loadConfig from 'tailwindcss/loadConfig.js';
import autoprefixer from 'autoprefixer';

export const workbenchRoot=fileURLToPath(new URL('..',import.meta.url));
export const projectRoot=fs.realpathSync(process.env.UI_EXPLORER_PROJECT_ROOT||workbenchRoot);
export const localRoot=path.join(workbenchRoot,'.local/ui-explorer');
const settings=path.join(projectRoot,'tailwind.config.ts');
const appTailwind=fs.existsSync(settings)?loadConfig(settings):{};

export function isolationPlugin(){return {
  name:'xpeed-explorer-isolation',enforce:'pre',
  resolveId(id,importer){
    if(id==='server-only'||id.startsWith('@server/'))return '\0xpeed-blocked-server';
    const mappings={
      '@/integrations/supabase/client':'src/harness/fake-supabase.ts',
      '@/lib/auth/google':'src/harness/fake-google.ts',
      '@/components/auth/GoogleIdentityButton':'src/harness/FakeGoogleButton.tsx',
    };
    if(Object.hasOwn(mappings,id))return path.join(projectRoot,mappings[id]);
    const resolved=(id.startsWith('@/')?path.join(projectRoot,'src',id.slice(2)):id.startsWith('@shared/')?path.join(projectRoot,'shared',id.slice(8)):id.startsWith('.')&&importer?path.resolve(path.dirname(importer),id):id).replaceAll('\\','/');
    const production=path.join(projectRoot,'src').replaceAll('\\','/');
    if(resolved===production+'/harness/fake-bluetooth'||resolved===production+'/harness/fake-bluetooth.ts')return path.join(workbenchRoot,'ui-explorer/adapters.tsx');
    for(const [original,fake] of [['integrations/supabase/client','harness/fake-supabase.ts'],['lib/auth/google','harness/fake-google.ts'],['components/auth/GoogleIdentityButton','harness/FakeGoogleButton.tsx']]){
      if(resolved===production+'/'+original||resolved===production+'/'+original+'.ts'||resolved===production+'/'+original+'.tsx')return path.join(projectRoot,'src',fake);
    }
    if(resolved.startsWith(projectRoot.replaceAll('\\','/')+'/server/'))return '\0xpeed-blocked-server';
  },
  load(id){if(id==='\0xpeed-blocked-server')throw Error('Server modules cannot run inside UI Explorer.');},
  transform(code,id){
    if(/\.(?:css)$/.test(id.split('?')[0]))return code.replace(/@import\s+(?:url\(\s*)?(['"])https?:[^\r\n]*?\1\s*\)?\s*;/g,'');
  },
};}
export function viteConfig(plugins=[]){return {
  root:workbenchRoot,configFile:false,envDir:false,envPrefix:'UI_EXPLORER_PUBLIC_UNUSED_',
  cacheDir:path.join(localRoot,'vite-cache',createHash('sha256').update(projectRoot).digest('hex').slice(0,16)),publicDir:path.join(projectRoot,'public'),
  plugins:[isolationPlugin(),...plugins],
  resolve:{alias:{'@':path.join(projectRoot,'src'),'@shared':path.join(projectRoot,'shared')},dedupe:['react','react-dom']},
  esbuild:{jsx:'automatic'},
  css:{postcss:{plugins:[tailwind({...appTailwind,content:[path.join(projectRoot,'src/**/*.{ts,tsx}'),path.join(workbenchRoot,'ui-explorer/**/*.{ts,tsx}')]}),autoprefixer()]}},
  optimizeDeps:{include:['react','react-dom/client','react/jsx-runtime','@tanstack/react-query']},
  define:{'process.env.NODE_ENV':'"development"','import.meta.env.VITE_ENABLE_VIRTUAL':'"true"','import.meta.env.VITE_HARNESS_ADMIN':'"false"',
    ...Object.fromEntries(['HARNESS_ONE_LAP','HARNESS_NO_LAPS','HARNESS_API_DOWN','VITE_HARNESS_ADMIN','HARNESS_NEW_DRIVER'].map(key=>['process.env.'+key,'globalThis.__XPEED_HARNESS_ENV__.'+key]))},
};}
