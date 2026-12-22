const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
test('manifest uses local actor without process.loadEnvFile on early Node 20',()=>{
 const dir=fs.mkdtempSync(path.resolve('.manifest-test-'));
 try{
  for(const d of ['scripts','public'])fs.mkdirSync(path.join(dir,d));
  fs.copyFileSync('scripts/generateManifest.mjs',path.join(dir,'scripts/generateManifest.mjs'));
  fs.writeFileSync(path.join(dir,'.env'),'NEXT_PUBLIC_GITHUB_ACTOR=sample-fork\n');
  const env={...process.env};delete env.NEXT_PUBLIC_GITHUB_ACTOR;
  execFileSync(process.execPath,['-e',`process.loadEnvFile=undefined;import('./scripts/generateManifest.mjs')`],{cwd:dir,env});
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'public/manifest.json'))).start_url,'/Chords-Web/');
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
