// argv: in.json out.json. Every change of every song, with its lead, pause and wrong count
const L:any=await import('./klib46.mts');const {writeFileSync}=await import('node:fs');const {S,K,songs}=L;const D=JSON.parse(L.readFileSync(process.argv[2]!,'utf8'));const out:any[]=[];
for(const [name,v] of [...Object.entries(D),['operator',null]] as any[])songs.forEach((s:any,i:number)=>{const x=v===null?L.operatorScreen(S[i]):Object.keys(v).some(k=>s.id.endsWith(k))?L.canon(s.id,K(v,s.id)):null;if(!x)return;let prev:any=null;const m=L.measureSong(L.truthOf(S[i]),x,v===null?undefined:{given:true});
 out.push({name,song:s.id.split('/').pop(),wrong:m.wrong.length,wrongs:m.wrong,rows:m.passages.map((p:any)=>{const q=p.passage;const r={slide:q.slide,start:q.startMs,end:q.endMs,arrival:p.arrival,lead:p.leadMs,pause:q.startMs-(prev?.endMs??0),from:prev?.slide??null,len:prev?q.startMs-prev.startMs:null};prev=q;return r})})});
writeFileSync(process.argv[3]!,JSON.stringify(out));
