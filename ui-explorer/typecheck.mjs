import ts from 'typescript';
import path from 'node:path';
import fs from 'node:fs';
import {projectRoot,workbenchRoot} from './config.mjs';
const configFile=fs.existsSync(path.join(projectRoot,'tsconfig.app.json'))?'tsconfig.app.json':'tsconfig.json';
const config=ts.readConfigFile(path.join(projectRoot,configFile),ts.sys.readFile);
if(config.error)throw Error(ts.flattenDiagnosticMessageText(config.error.messageText,' '));
const parsed=ts.parseJsonConfigFileContent(config.config,ts.sys,projectRoot);
const files=fs.readdirSync(path.join(workbenchRoot,'ui-explorer')).filter(f=>/\.tsx?$/.test(f)).map(f=>path.join(workbenchRoot,'ui-explorer',f));
files.push(...parsed.fileNames.filter(file=>file.endsWith('.d.ts')));
const paths={'@/*':[path.join(projectRoot,'src/*')],'@shared/*':[path.join(projectRoot,'shared/*')],'#shared/*':[path.join(projectRoot,'shared/*')]};
const program=ts.createProgram(files,{...parsed.options,target:ts.ScriptTarget.ES2022,lib:['lib.es2022.d.ts','lib.dom.d.ts','lib.dom.iterable.d.ts'],noEmit:true,incremental:false,allowJs:true,jsx:ts.JsxEmit.ReactJSX,paths});
const diagnostics=ts.getPreEmitDiagnostics(program);
if(diagnostics.length){console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics,{getCanonicalFileName:f=>f,getCurrentDirectory:()=>projectRoot,getNewLine:()=> '\n'}));process.exitCode=1;}
else console.log(`Explorer TypeScript passed (${files.length} tool files and their real component graph).`);
