// Preserve all metadata and line endings; only replace dialogue text.
export function parse(text, ext) {
 const lines=text.split(/(\r\n|\n|\r)/); const slots=[];
 const add=(i,start=0)=>{const value=lines[i].slice(start); if(value.trim()) slots.push({i,start,value});};
 if(['ass','ssa'].includes(ext)) {
  let events=false, fields=[];
  for(let i=0;i<lines.length;i+=2){const l=lines[i]; if(/^\s*\[.*\]/.test(l)){events=/^\s*\[Events\]/i.test(l);fields=[];} if(!events)continue;
   if(/^\s*Format:/i.test(l))fields=l.split(':')[1].split(',').map(x=>x.trim().toLowerCase());
   if(/^\s*Dialogue:/i.test(l)){if(!fields.length||fields.at(-1)!=='text')throw Error('Unsupported ASS/SSA event format'); let p=l.indexOf(':')+1;for(let j=1;j<fields.length;j++){p=l.indexOf(',',p)+1;if(!p)throw Error('Invalid dialogue');}add(i,p);}
  }
 } else {let active=false, skip=false;for(let i=0;i<lines.length;i+=2){const l=lines[i];if(!l.trim()){active=false;skip=false;continue;}if(ext==='vtt'&&/^(NOTE(?:\s|$)|STYLE\s*$|REGION\s*$)/.test(l)){skip=true;active=false;}if(skip)continue;if(/^\s*(?:\d{2,}:)?\d{2}:\d{2}[,.]\d{3}\s+-->\s+/.test(l)){active=true;continue;}if(active)add(i);}}
 if(!slots.length)throw Error('No supported dialogue found');return {lines,slots};
}
export function fragments(value){return value.split(/(\{[^}]*\}|<[^>]*>|\\[Nnh])/g).map((text,i)=>({text,protected:i%2===1}));}
export function outputName(name,suffix){if(/[\\/:*?"<>|\x00-\x1f]/.test(suffix)||suffix.length>80)throw Error('Invalid suffix');if(!/^[^/\\\x00-\x1f]+\.(srt|ass|ssa|vtt)$/i.test(name))throw Error('Invalid filename');return name.replace(/(\.[^.]+)$/,()=>suffix+name.match(/\.[^.]+$/)[0]);}
async function safeTranslate(translate,texts){let r;try{r=await translate(texts);}catch(e){const bad=e instanceof SyntaxError||(e instanceof TypeError&&e.message!=='fetch failed');if(!bad||texts.length===1)throw e;}if(Array.isArray(r)&&r.length===texts.length&&r.every(x=>typeof x==='string'))return r.map(x=>x.replace(/\s*[\r\n]+\s*/g,' '));if(texts.length===1)throw Error('Invalid provider response');const h=Math.ceil(texts.length/2);return [...await safeTranslate(translate,texts.slice(0,h)),...await safeTranslate(translate,texts.slice(h))];}
export async function translateFile(text,ext,translate,onProgress=()=>{}){const {lines,slots}=parse(text,ext);const pieces=slots.map(s=>fragments(s.value));const work=pieces.flat().filter(p=>!p.protected&&p.text.trim());let done=0;for(let i=0;i<work.length;){let batch=[],chars=0;while(i<work.length&&batch.length<64&&(!batch.length||chars+work[i].text.length<=4000)){const p=work[i++];if(p.text.length>4000)throw Error('Dialogue fragment too long');batch.push(p);chars+=p.text.length;}const result=await safeTranslate(translate,batch.map(p=>p.text));batch.forEach((p,j)=>{if(typeof result[j]!=='string'||/[\r\n]/.test(result[j]))throw Error('Invalid translated text');p.text=result[j];});done+=batch.length;onProgress(done/work.length);}
 slots.forEach((s,i)=>{lines[s.i]=lines[s.i].slice(0,s.start)+pieces[i].map(p=>p.text).join('');});return lines.join('');}
