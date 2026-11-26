import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';
const db = createClient('https://jeepeipriectilpcsvyq.supabase.co', 'sb_publishable_5ySE_R7lw3JfX_4IHm_3uA_QM8E3RRx');
const el = (id) => document.getElementById(id);
const say = (message) => { el('status').textContent = message; };
const roles = {administrator:'Yönetici',marketing:'Pazarlama',planning:'Planlama',production:'Üretim',quality:'Kalite',warehouse:'Depo',shipping:'Sevkiyat',viewer:'Görüntüleme'};
const types = {raw_material:'Hammadde',packaging:'Ambalaj',finished_good:'Mamul'};
let items = [];
let selectedId = null;
let currentUser = null;
for (const id of ['role','newUserRole']) {
  el(id).replaceChildren(...Object.entries(roles).map(([value,label]) => new Option(label,value)));
}
const checked = async (request) => {
  const {data,error} = await request;
  if(error) throw error;
  return data;
};
const safe = (handler) => async (event) => {
  event?.preventDefault();
  const button = event?.submitter;
  if(button) button.disabled = true;
  try { await handler(event); } catch(error) { say(error.message); }
  finally { if(button) button.disabled = false; }
};
function resetItem() {
  selectedId = null;
  el('itemForm').reset();
  for(const field of ['sku','category','uom']) el(field).disabled = false;
}
function renderItems() {
  el('itemRows').replaceChildren();
  const query = el('itemSearch').value.toLocaleLowerCase('tr');
  for(const item of items.filter((item) => (item.sku+' '+item.name).toLocaleLowerCase('tr').includes(query))) {
    const row = document.createElement('tr');
    const first = document.createElement('td');
    const button = document.createElement('button');
    button.textContent = item.sku;
    button.className = 'secondary';
    button.onclick = () => {
      selectedId = item.id;
      el('sku').value=item.sku;
      el('itemName').value=item.name;
      el('category').value=item.category;
      el('uom').value=item.uom;
      for(const field of ['sku','category','uom']) el(field).disabled = true;
    };
    first.append(button);
    row.append(first);
    for(const value of [item.name,types[item.category],item.uom]) {
      const cell=document.createElement('td');cell.textContent=value;row.append(cell);
    }
    el('itemRows').append(row);
  }
}
async function loadItems() {
  items=await checked(db.from('items').select('*').order('sku'));
  renderItems();
  const previous=el('recipeProduct').value;
  el('recipeProduct').replaceChildren(new Option('Mamul seçin',''),...items.filter((item)=>item.category==='finished_good'&&item.active).map((item)=>new Option(item.sku+' — '+item.name,item.id)));
  el('recipeProduct').value=previous;
}

function recipeTotal() {
  const total=[...el('recipeLines').querySelectorAll('input')].reduce((sum,input)=>sum+Number(input.value||0),0);
  const valid=Math.abs(total-1000)<0.0001;
  el('recipeTotal').textContent='Toplam '+total+' / 1000 gr'+(valid?'':' — Kaydetmek için toplam 1000 gr olmalıdır.');
  el('recipeTotal').style.color=valid?'#087766':'#a63131';
  el('recipeTotal').setAttribute('role','alert');
}
function addRecipeLine(line) {
  const container=document.createElement('div');
  const label=document.createElement('label');label.textContent='Hammadde';
  const select=document.createElement('select');select.required=true;
  select.replaceChildren(new Option('Hammadde seçin',''),...items.filter((item)=>item.category==='raw_material'&&item.active).map((item)=>new Option(item.sku+' — '+item.name,item.id)));
  const gramsLabel=document.createElement('label');gramsLabel.textContent='Gram / 1000 gr mamul';
  const input=document.createElement('input');input.type='number';input.min='0.001';input.step='0.001';input.required=true;input.oninput=recipeTotal;
  const remove=document.createElement('button');remove.type='button';remove.className='secondary';remove.textContent='Kaldır';remove.onclick=()=>{container.remove();recipeTotal();};
  if(line){select.value=line.raw_item_id;input.value=line.grams_per_kg;}
  label.append(select);gramsLabel.append(input);container.append(label,gramsLabel,remove);el('recipeLines').append(container);recipeTotal();
}
function resetRecipe() {
  el('recipeForm').reset();el('recipeProduct').disabled=false;el('recipeLines').replaceChildren();addRecipeLine();
}
async function loadRecipes() {
  const recipes=await checked(db.from('recipes').select('*,recipe_lines(*)').order('id',{ascending:false}));
  el('recipeRows').replaceChildren();
  for(const recipe of recipes){
    const section=document.createElement('section');
    const title=document.createElement('h3');
    const product=items.find((item)=>item.id===recipe.finished_item_id);
    title.textContent=(product?.sku||recipe.finished_item_id)+' · '+recipe.revision+(recipe.active?' · Aktif':'');
    const detail=document.createElement('p');
    detail.textContent=recipe.recipe_lines.map((line)=>(items.find((item)=>item.id===line.raw_item_id)?.sku||line.raw_item_id)+': '+line.grams_per_kg+' gr').join(' + ');
    const button=document.createElement('button');button.textContent='Yeni sürüm olarak düzenle';button.className='secondary';
    button.onclick=()=>{resetRecipe();el('recipeProduct').value=recipe.finished_item_id;el('recipeProduct').disabled=true;el('recipeLines').replaceChildren();recipe.recipe_lines.forEach(addRecipeLine);el('recipeRevision').focus();};
    section.append(title,detail,button);el('recipeRows').append(section);
  }
}
async function loadUsers() {
  const users=await checked(db.from('app_users').select('*').order('display_name'));
  el('userRows').replaceChildren();
  for(const user of users) {
    const row=document.createElement('tr');
    const name=document.createElement('td');
    const button=document.createElement('button');button.className='secondary';button.textContent=user.display_name;
    button.onclick=()=>{el('userId').value=user.user_id;el('displayName').value=user.display_name;el('role').value=user.role;el('active').value=String(user.active);};
    name.append(button);row.append(name);
    for(const value of [roles[user.role],user.active?'Aktif':'Pasif']) {
      const cell=document.createElement('td');cell.textContent=value;row.append(cell);
    }
    el('userRows').append(row);
  }
}
async function connect() {
  const {data:{user},error}=await db.auth.getUser();
  if(error && error.name!=='AuthSessionMissingError') throw error;
  currentUser=user;
  el('login').hidden=Boolean(user);
  el('workspace').hidden=true;
  if(!user){say('E-posta ve parolanızla giriş yapın.');return;}
  const profile=await checked(db.from('app_users').select('*').eq('user_id',user.id).single());
  if(!profile.active || profile.role!=='administrator') throw new Error('Bu test ekranına erişmek için aktif administrator yetkisi gerekir.');
  el('workspace').hidden=false;
  el('identity').textContent=user.email+' · Yönetici';
  await loadItems();
  await Promise.all([loadUsers(),loadRecipes()]);
  if(!el('recipeLines').children.length)addRecipeLine();
  say('Supabase bağlantısı hazır. Stok ve kullanıcı tanımlarını test edebilirsiniz.');
}
el('login').onsubmit=safe(async()=>{await checked(db.auth.signInWithPassword({email:el('email').value.trim(),password:el('password').value}));el('password').value='';await connect();});
el('logout').onclick=safe(async()=>{await checked(db.auth.signOut());currentUser=null;el('identity').textContent='';resetItem();el('itemRows').replaceChildren();el('userRows').replaceChildren();await connect();});
el('itemForm').onsubmit=safe(async()=>{
  const name=el('itemName').value.trim();
  if(!name) throw new Error('Stok adı zorunludur.');
  if(selectedId) await checked(db.from('items').update({name}).eq('id',selectedId).select().single());
  else await checked(db.from('items').insert({sku:el('sku').value.trim().toUpperCase(),name,category:el('category').value,uom:el('uom').value.trim(),created_at:new Date().toISOString()}).select().single());
  resetItem();await loadItems();say('Stok kartı kaydedildi.');
});
el('userForm').onsubmit=safe(async()=>{
  if(!el('userId').value)throw new Error('Listeden bir kullanıcı seçin.');
  await checked(db.from('app_users').update({display_name:el('displayName').value.trim(),role:el('role').value,active:el('active').value==='true'}).eq('user_id',el('userId').value).select().single());
  await loadUsers();say('Kullanıcı yetkileri kaydedildi.');
});
el('addUserForm').onsubmit=safe(async()=>{
  await checked(db.rpc('register_app_user',{target_email:el('newUserEmail').value.trim(),target_name:el('newUserName').value.trim(),target_role:el('newUserRole').value}));
  el('addUserForm').reset();await loadUsers();say('Giriş hesabı uygulamaya eklendi.');
});
el('newItem').onclick=resetItem;
el('itemSearch').oninput=renderItems;
el('refreshItems').onclick=safe(loadItems);
el('refreshUsers').onclick=safe(loadUsers);
el('recipeForm').onsubmit=safe(async()=>{
  const lines=[...el('recipeLines').children].map((row)=>({item_id:Number(row.querySelector('select').value),grams:Number(row.querySelector('input').value)}));
  if(!lines.length||lines.some((line)=>!line.item_id||line.grams<=0)||Math.abs(lines.reduce((sum,line)=>sum+line.grams,0)-1000)>0.0001) {
    el('recipeTotal').textContent='Reçete kaydedilmedi. Hammaddeleri seçin. Toplam 1000 gram olmalıdır.';
    el('recipeTotal').style.color='#a63131';
    el('recipeTotal').scrollIntoView({block:'center'});
    return;
  }
  if(new Set(lines.map((line)=>line.item_id)).size!==lines.length)throw new Error('Aynı hammaddeyi iki kez eklemeyin.');
  await checked(db.rpc('save_recipe',{product_id:Number(el('recipeProduct').value),revision_name:el('recipeRevision').value.trim(),lines}));
  resetRecipe();await loadRecipes();say('Reçete yeni sürüm olarak kaydedildi.');
});
el('addRecipeLine').onclick=()=>addRecipeLine();
el('newRecipe').onclick=resetRecipe;
el('refreshRecipes').onclick=safe(async()=>{await loadItems();await loadRecipes();});
for(const button of document.querySelectorAll('[data-tab]'))button.onclick=()=>{for(const tab of ['items','users','recipes'])el(tab).hidden=button.dataset.tab!==tab;};
connect().catch((error)=>say(error.message));
