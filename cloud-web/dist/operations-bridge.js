import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
const db=createClient('https://jeepeipriectilpcsvyq.supabase.co','sb_publishable_5ySE_R7lw3JfX_4IHm_3uA_QM8E3RRx');
async function rpc(name,args) {
  const {data,error}=await db.rpc(name,args);
  if(error)throw new Error(error.message);
  return data;
}
window.yarnApi=async(route,verb='GET',payload={})=>{
  const reports={'/api/reports/stock':'stock_report','/api/reports/quality':'quality_report','/api/team-progress':'team_progress'};
  if(reports[route])return rpc('yarn_report',{report_name:reports[route]});
  return rpc('yarn_api',{route,verb,payload});
};
const labelUrl=(url)=>{
  if(typeof url==='string' && url.startsWith('/labels/'))return '/labels.html?path='+encodeURIComponent(url);
  return url;
};
const originalOpen=window.open.bind(window);
window.open=(url,...args)=>originalOpen(labelUrl(url),...args);
document.addEventListener('click',(event)=>{
  const link=event.target.closest('a[href^="/labels/"]');
  if(link)link.href=labelUrl(link.getAttribute('href'));
},true);
const {data:{user},error}=await db.auth.getUser();
if(!user||error)location.replace('/');
else {
  window.yarnConnected=true;
  window.dispatchEvent(new Event('yarn-ready'));
}
