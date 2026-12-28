import {build} from 'esbuild';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';

// The three screens are built the same way: one HTML template and one
// bundled entry point each, all stamped with a single build version.
const pages=[
 {html:'index.html',entry:'source.mjs',dir:''},
 {html:'post.html',entry:'post.mjs',dir:'post/'},
 {html:'magic.html',entry:'magic.mjs',dir:'magic/'},
];
const out=process.env.OUT_DIR||'dist';
for(const page of pages)await mkdir(out+'/'+page.dir,{recursive:true});
let endpoint=process.env.BOARD_ENDPOINT;
if(!endpoint){
  const config=await readFile('config.js','utf8').catch(()=>'');
  endpoint=(config.match(/https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec/)||[])[0]||'';
}
if(endpoint&&!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(endpoint))throw Error('expected an Apps Script deployment URL');
// Publish a new marker for HTML, configuration, or JavaScript changes.
const clientId=process.env.GOOGLE_CLIENT_ID||'728154182351-5ribj1diqcp8jpfo3rnqk9rei1aka98t.apps.googleusercontent.com';
const config='window.BOARD_ENDPOINT='+JSON.stringify(endpoint||'')+';window.GOOGLE_CLIENT_ID='+JSON.stringify(clientId)+';\n';
for(const page of pages){
  page.template=await readFile(page.html,'utf8');
  const {outputFiles:[bundle]}=await build({entryPoints:[page.entry],outfile:out+'/'+page.dir+'app.js',bundle:true,minify:true,platform:'browser',format:'iife',target:'es2022',write:false});
  page.bundle=bundle.contents;
}
// The PowerPoint library is most of the viewer bundle, so it ships as its own
// file and is fetched only when the PPT button is pressed.
const {outputFiles:[pptxLib]}=await build({entryPoints:['pptx-lib.entry.mjs'],outfile:out+'/pptx-lib.js',bundle:true,minify:true,platform:'browser',format:'iife',target:'es2022',write:false});
const pptxBundle=pptxLib.contents;
const hash=createHash('sha256');
for(const page of pages)hash.update(page.template);
hash.update(config);
for(const page of pages)hash.update(page.bundle);
hash.update(pptxBundle);
const version=hash.digest('hex').slice(0,20);
await Promise.all([
  ...pages.flatMap(page=>[
    writeFile(out+'/'+page.dir+'app.js',page.bundle),
    writeFile(out+'/'+page.dir+'index.html',page.template.replaceAll('__WHITEBOARD_BUILD__',version)),
  ]),
  writeFile(out+'/config.js',config),
  writeFile(out+'/pptx-lib.js',pptxBundle),
  writeFile(out+'/404.html',await readFile('404.html','utf8')),
]);
