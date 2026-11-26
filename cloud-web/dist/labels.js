import {createClient} from 'https://esm.sh/@supabase/supabase-js@2.49.1';
const db=createClient('https://jeepeipriectilpcsvyq.supabase.co','sb_publishable_5ySE_R7lw3JfX_4IHm_3uA_QM8E3RRx');
const patterns={"0":"nnnwwnwnn","1":"wnnwnnnnw","2":"nnwwnnnnw","3":"wnwwnnnnn","4":"nnnwwnnnw","5":"wnnwwnnnn","6":"nnwwwnnnn","7":"nnnwnnwnw","8":"wnnwnnwnn","9":"nnwwnnwnn","A":"wnnnnwnnw","B":"nnwnnwnnw","C":"wnwnnwnnn","D":"nnnnwwnnw","E":"wnnnwwnnn","F":"nnwnwwnnn","G":"nnnnnwwnw","H":"wnnnnwwnn","I":"nnwnnwwnn","J":"nnnnwwwnn","K":"wnnnnnnww","L":"nnwnnnnww","M":"wnwnnnnwn","N":"nnnnwnnww","O":"wnnnwnnwn","P":"nnwnwnnwn","Q":"nnnnnnwww","R":"wnnnnnwwn","S":"nnwnnnwwn","T":"nnnnwnwwn","U":"wwnnnnnnw","V":"nwwnnnnnw","W":"wwwnnnnnn","X":"nwnnwnnnw","Y":"wwnnwnnnn","Z":"nwwnwnnnn","-":"nwnnnnwnw",".":"wwnnnnwnn"," ":"nwwnnnwnn","*":"nwnnwnwnn"};
const namespace='http://www.w3.org/2000/svg';
function barcode(value){
  const svg=document.createElementNS(namespace,'svg');
  let x=10;
  for(const character of '*'+value+'*'){
    const pattern=patterns[character];
    if(!pattern)throw new Error('Barkod karakteri desteklenmiyor');
    [...pattern].forEach((part,index)=>{
      const width=part==='w'?3:1;
      if(index%2===0){const rect=document.createElementNS(namespace,'rect');rect.setAttribute('x',x);rect.setAttribute('y',0);rect.setAttribute('width',width);rect.setAttribute('height',50);svg.append(rect);}
      x+=width;
    });
    x+=2;
  }
  svg.setAttribute('viewBox','0 0 '+(x+10)+' 70');
  const text=document.createElementNS(namespace,'text');text.textContent=value;text.setAttribute('x',(x+10)/2);text.setAttribute('y',65);text.setAttribute('text-anchor','middle');text.setAttribute('font-size',10);svg.append(text);
  return svg;
}
try{
  const path=new URLSearchParams(location.search).get('path')||'';
  const [, ,kind,identifier]=path.split('/');
  const {data,error}=await db.rpc('yarn_label',{kind,identifier});
  if(error)throw error;
  if(!data?.length)throw new Error('Etiket bulunamadı');
  for(const label of data){
    const article=document.createElement('article');const title=document.createElement('h2');title.textContent=label.title;
    const detail=document.createElement('p');detail.textContent=label.detail;
    article.append(title,barcode(label.barcode),detail);document.getElementById('sheet').append(article);
  }
  document.getElementById('status').textContent=data.length+' etiket hazır';
}catch(error){document.getElementById('status').textContent=error.message;}
