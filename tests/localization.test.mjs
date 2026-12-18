import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {COPY_ROWS,copy,copyLanguage} from '../web/ux-copy.mjs';
import {WORDS} from '../web/ui-words.js';

const languages=['ar','cop','egy'];
const script={ar:/\p{Script=Arabic}/u,cop:/\p{Script=Coptic}/u,egy:/\p{Script=Egyptian_Hieroglyphs}/u};
test('every app copy key is available in all selectable scripts',()=>{
 for(const [key,values] of Object.entries(COPY_ROWS)){
  assert.equal(values.length,3,key);
  for(const [i,language] of languages.entries()){
   assert.ok(values[i].trim(),language+' '+key);
   assert.equal(copy(language,key),values[i],language+' '+key);
   assert.equal(copyLanguage(language,key),language);
   assert.match(values[i],script[language],language+' '+key);
   for(const other of languages.filter(l=>l!==language))
    assert.doesNotMatch(values[i],script[other],language+' '+key);
  }
 }
 for(const key of Object.keys(WORDS.ar))for(const language of languages)assert.ok(WORDS[language][key],language+' '+key);
});
test('renderers do not force Arabic on explanatory text',async()=>{
 for(const path of ['app.js','backup.js','keyboard.js','recovery.js']){
  const source=await readFile(new URL('../web/'+path,import.meta.url),'utf8');
  assert.doesNotMatch(source,/lang="ar"|document\.documentElement\.lang\s*=\s*['"]ar['"]/,path);
  for(const [,key] of source.matchAll(/(?:U\(|copy\(lang,)'([a-zA-Z]+)'\)/g)){
   assert.ok(COPY_ROWS[key]||WORDS.ar[key],path+' missing copy key '+key);
  }
 }
});
