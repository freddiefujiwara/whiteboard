// Explicit opt-in local/stage build. Never added to the ordinary site build.
import {build} from 'esbuild';
import {mkdir,readFile,writeFile,realpath} from 'node:fs/promises';
import path from 'node:path';
const out=process.env.UNIFIED_STAGE_OUT;
if(!out||!path.isAbsolute(out)||path.basename(out)!=='unified-stage')throw Error('set UNIFIED_STAGE_OUT to an absolute dedicated unified-stage directory');
// Do not write into the repository or ordinary dist (including symlinks).
const root=await realpath(process.cwd());
const external=dir=>{const relative=path.relative(root,dir);return relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative);};
if(!external(path.resolve(out)))throw Error('stage output must be outside the source checkout');
await mkdir(out,{recursive:true});
if(!external(await realpath(out)))throw Error('stage output must be outside the source checkout');
const style=(await readFile('index.html','utf8')).match(/<style>([\s\S]*?)<\/style>/)[1];
const html=(await readFile('unified-stage.html','utf8')).replace('__WHITEBOARD_STYLE__',style);
await build({entryPoints:['unified-stage-entry.mjs'],outfile:path.join(out,'app.js'),bundle:true,platform:'browser',format:'iife',target:'es2022'});
await writeFile(path.join(out,'index.html'),html);
// Operator must supply explicit staging endpoints and generation, never keys.
await writeFile(path.join(out,'config.example.js'),'window.WHITEBOARD_UNIFIED_STAGE=null;\n');
