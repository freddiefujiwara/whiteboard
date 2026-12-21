import {build} from 'esbuild';
import {mkdir,copyFile,writeFile,readFile} from 'node:fs/promises';
const out=process.env.OUT_DIR||'dist';
await mkdir(out,{recursive:true});
await copyFile('index.html',out+'/index.html');
let endpoint=process.env.BOARD_ENDPOINT;
if(!endpoint){
  const config=await readFile('config.js','utf8').catch(()=>'');
  endpoint=(config.match(/https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec/)||[])[0]||'';
}
if(endpoint&&!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(endpoint))throw Error('expected an Apps Script deployment URL');
await writeFile(out+'/config.js','window.BOARD_ENDPOINT='+JSON.stringify(endpoint||'')+';\n');
await build({entryPoints:['source.mjs'],outfile:out+'/app.js',bundle:true,minify:true,platform:'browser',format:'iife',target:'es2022'});
