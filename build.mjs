import {build} from 'esbuild';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const out=process.env.OUT_DIR||'dist';
await mkdir(out,{recursive:true});
await mkdir(out+'/post',{recursive:true});
await mkdir(out+'/magic',{recursive:true});
let endpoint=process.env.BOARD_ENDPOINT;
if(!endpoint){
  const config=await readFile('config.js','utf8').catch(()=>'');
  endpoint=(config.match(/https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec/)||[])[0]||'';
}
if(endpoint&&!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(endpoint))throw Error('expected an Apps Script deployment URL');
// Publish a new marker for HTML, configuration, or JavaScript changes.
const clientId=process.env.GOOGLE_CLIENT_ID||'728154182351-5ribj1diqcp8jpfo3rnqk9rei1aka98t.apps.googleusercontent.com';
const config='window.BOARD_ENDPOINT='+JSON.stringify(endpoint||'')+';window.GOOGLE_CLIENT_ID='+JSON.stringify(clientId)+';\n';
const html=await readFile('index.html','utf8');
const {outputFiles:[bundle]}=await build({entryPoints:['source.mjs'],outfile:out+'/app.js',bundle:true,minify:true,platform:'browser',format:'iife',target:'es2022',write:false});
const {outputFiles:[postBundle]}=await build({entryPoints:['post.mjs'],outfile:out+'/post/app.js',bundle:true,minify:true,platform:'browser',format:'iife',target:'es2022',write:false});
const {outputFiles:[magicBundle]}=await build({entryPoints:['magic.mjs'],outfile:out+'/magic/app.js',bundle:true,minify:true,platform:'browser',format:'iife',target:'es2022',write:false});
const postHtml=await readFile('post.html','utf8'),magicHtml=await readFile('magic.html','utf8');
const version=createHash('sha256').update(html).update(postHtml).update(magicHtml).update(config).update(bundle.contents).update(postBundle.contents).update(magicBundle.contents).digest('hex').slice(0,20);
await Promise.all([
  writeFile(out+'/app.js',bundle.contents),
  writeFile(out+'/post/app.js',postBundle.contents),
  writeFile(out+'/magic/app.js',magicBundle.contents),
  writeFile(out+'/magic/index.html',magicHtml.replaceAll('__WHITEBOARD_BUILD__',version)),
  writeFile(out+'/post/index.html',postHtml.replaceAll('__WHITEBOARD_BUILD__',version)),
  writeFile(out+'/config.js',config),
  writeFile(out+'/index.html',html.replaceAll('__WHITEBOARD_BUILD__',version)),
  writeFile(out+'/404.html',await readFile('404.html','utf8')),
]);
