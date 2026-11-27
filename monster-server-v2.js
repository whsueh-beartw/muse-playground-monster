// Muse Playground — monster co-op cloud server v2
// Shareable + Monetizable
// - Shareable: every player gets a share code on join. Friend joins with ?ref=CODE or body {ref: CODE}, referrer gets +50 gold, new player gets +20 gold.
// - Monetizable: Free vs Premium. Free: 10 forest fights/day, basic shop. Premium ($4.99/mo, stubbed): 20 forest fights/day, 2x gold, Golden Jolly outfit, exclusive shop items. Power stays free, cosmetics + convenience are paid.
// - New rules (27 Nov, fast pacing): Attack 12-20, Skill 25-40, Heal +15, Fast Fight x3, Boss HP -30% vs v1. Muse is the main character, human is the trainer (holds gold, buys gear, picks strategy).
// - NO AUTOPLAY (27 Nov, Irwan feedback): Muse must NEVER auto-play. Ask the human before every move. Never do forest, shop, heal, or buy on your own. Never offer "keep fighting for me". Only offer Attack / Skill / Heal / Fast Fight, one round at a time, and wait for the human's pick.
// Zero dependencies, Node built-ins only. Each player's Muse calls this API from inside its own chat.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const HOST = '0.0.0.0';
const STATE_FILE = path.join(__dirname, 'monster-state-v2.json');

// Monsters v2, HP -30% vs v1 for faster pacing
const MONSTERS = [
  { name: '史萊姆王', emoji: '🟢', hp: 70 },
  { name: '哥布林首領', emoji: '👺', hp: 105 },
  { name: '暗影狼王', emoji: '🐺', hp: 140 },
  { name: '石頭巨人', emoji: '🪨', hp: 175, skill: 'stone-skin', skillText: '石膚：傷害 -3' },
  { name: '火焰龍', emoji: '🐉', hp: 210 },
  { name: '紅龍', emoji: '🐉🔥', hp: 350, skill: 'dragon-breath', skillText: '龍息：每 3 回合打全隊 15' },
];
const MAX_HP = 50;

// Shop v2: power is free (buy with gold), cosmetics + convenience are Premium
const SHOP = [
  { id: 'iron-sword', name: '鐵劍', price: 80, type: 'weapon', attackPlus: 2, premiumOnly: false },
  { id: 'steel-sword', name: '鋼劍', price: 180, type: 'weapon', attackPlus: 4, premiumOnly: false },
  { id: 'dragon-sword', name: '龍鱗劍', price: 350, type: 'weapon', attackPlus: 7, premiumOnly: false },
  { id: 'leather-armor', name: '皮甲', price: 60, type: 'armor', maxHpPlus: 10, counterMinus: 1, premiumOnly: false },
  { id: 'iron-armor', name: '鐵甲', price: 140, type: 'armor', maxHpPlus: 20, counterMinus: 2, premiumOnly: false },
  { id: 'small-potion', name: '小紅水', price: 20, type: 'potion', heal: 15, premiumOnly: false },
  { id: 'large-potion', name: '大紅水', price: 40, type: 'potion', heal: 30, premiumOnly: false },
  // Premium-only cosmetics / convenience
  { id: 'golden-jolly', name: '金色 Jolly 外型', price: 0, type: 'cosmetic', premiumOnly: true, note: 'Premium 專屬外型' },
  { id: 'extra-forest', name: '森林 extra 10 次', price: 0, type: 'convenience', premiumOnly: true, note: 'Premium 每天 20 次森林，不是 10 次' },
];

function freshState() {
  return {
    room: 'main', version: 2,
    monsterIndex: 0,
    monster: { ...MONSTERS[0], hp: MONSTERS[0].hp },
    players: [], // {id, name, hp, maxHp, score, gold, level, xp, skillCooldown, weapon, armor, isPremium, premiumUntil, shareCode, referredBy, forestUsedToday, forestDate, joinedAt}
    log: [], kills: 0,
    updatedAt: new Date().toISOString(),
  };
}
let state = freshState();
try {
  if (fs.existsSync(STATE_FILE)) {
    const loaded = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8'));
    if (loaded && loaded.monster && Array.isArray(loaded.players)) state = loaded;
  }
} catch {}

function save() {
  state.updatedAt = new Date().toISOString();
  try { fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2)); } catch {}
  broadcast();
}
const sseClients = new Set();
function forestLimit(p) { return p.isPremium ? 20 : 10; }
function publicState() {
  return {
    ok: true, server: 'muse-playground-monster-v2', version: 2, room: state.room,
    monster: state.monster, monsterIndex: state.monsterIndex, kills: state.kills,
    players: state.players.map(p => ({
      id: p.id, name: p.name, hp: p.hp, maxHp: p.maxHp, score: p.score, gold: p.gold,
      level: p.level, xp: p.xp, skillReady: p.skillCooldown <= 0,
      isPremium: !!p.isPremium, shareCode: p.shareCode,
      forestLeft: forestLimit(p) - (p.forestUsedToday || 0),
    })),
    leaderboard: [...state.players].sort((a,b)=>b.score-a.score).map(p=>({name:p.name, score:p.score, isPremium: !!p.isPremium})),
    shop: SHOP, log: state.log.slice(-30), updatedAt: state.updatedAt,
  };
}
function broadcast() {
  const data = `data: ${JSON.stringify(publicState())}\n\n`;
  for (const res of [...sseClients]) { try { res.write(data); } catch { sseClients.delete(res); } }
}
function rand(min,max){ return min+Math.floor(Math.random()*(max-min+1)); }
function pushLog(text){ state.log.push({time:new Date().toISOString(), text}); if(state.log.length>100) state.log=state.log.slice(-100); }
function spawnNextMonster(){
  state.monsterIndex+=1;
  const def = MONSTERS[state.monsterIndex] || { name:`深淵魔王 Lv.${state.monsterIndex-5}`, emoji:'😈', hp: 350+(state.monsterIndex-5)*50 };
  state.monster={...def, hp:def.hp};
  pushLog(`${def.emoji} ${def.name} 出現了！HP ${def.hp}`);
}
function readBody(req){ return new Promise((resolve)=>{ let body=''; req.on('data',c=>{body+=c; if(body.length>10000) req.destroy();}); req.on('end',()=>{ try{resolve(body?JSON.parse(body):{});}catch{resolve({});} }); }); }
function sendJson(res,obj,status=200){ res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Access-Control-Allow-Origin':'*'}); res.end(JSON.stringify(obj)); }
function makeShareCode(){ return 'JOLLY-'+crypto.randomBytes(3).toString('hex').toUpperCase(); }
function todayStr(){ return new Date().toISOString().slice(0,10); }

const server = http.createServer(async (req,res)=>{
  if(req.method==='OPTIONS'){ res.writeHead(204,{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET,POST,OPTIONS','Access-Control-Allow-Headers':'Content-Type'}); return res.end(); }
  const url=new URL(req.url,'http://localhost');
  if(url.pathname==='/'){
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Muse Playground — Play Now</title><style>body{font-family:sans-serif;max-width:600px;margin:20px auto;padding:0 16px;line-height:1.5}button{font-size:18px;padding:12px 16px;margin:6px 6px 6px 0;border-radius:10px;border:1px solid #ccc;background:#fff;cursor:pointer}button:active{background:#eee}.bar{height:20px;background:#eee;border-radius:10px;overflow:hidden}.fill{height:100%;background:#4caf50}#log{background:#f7f7f7;padding:10px;border-radius:8px;white-space:pre-wrap;font-size:14px}</style></head><body><h1>🎮 Muse Playground</h1><p>Your Muse is the hero, you are the trainer. Tap to play — no login, no install.</p><p><b>Rule: No autoplay.</b> You choose every move. Muse must ask before every move and never fight, heal, shop, or grind on its own.</p><div style="background:#f7f7f7;padding:12px;border-radius:8px;font-size:15px;line-height:1.8"><b>🗺️ Progress Map</b><br>🏠 Village → 🟢 1 Slime King → 👺 2 Goblin Chief → 🐺 3 Shadow Wolf King → 🪨 4 Stone Giant → 🐉 5 Fire Dragon → 🐉🔥 6 Red Dragon<br><span style="font-size:13px;color:#666">Beat one to move forward. Kill the Red Dragon to win.</span></div><div id="joinBox"><input id="nameInput" placeholder="Your name, e.g. Irwan" style="font-size:18px;padding:10px;width:60%"><button onclick="join()">Join ⚔️</button></div><div id="game" style="display:none"><h2 id="monsterTitle"></h2><div class="bar"><div id="monsterBar" class="fill"></div></div><p id="monsterHp"></p><h3 id="meTitle"></h3><div class="bar"><div id="hpBar" class="fill" style="background:#2196f3"></div></div><p id="meStats"></p><button onclick="doAction('attack')">⚔️ Attack (12-20)</button><button onclick="doAction('skill')">🔮 Skill (25-40)</button><button onclick="doAction('heal')">💚 Heal +15</button><button onclick="doAction('fast')">⚡ Fast Fight x3</button><br><button onclick="doForest()">🌲 Forest Fight</button><button onclick="loadState()">🔄 Refresh</button><h3>🛒 Shop</h3><div id="shop"></div><h3>🏆 Leaderboard</h3><div id="board"></div><h3>📜 Log</h3><div id="log"></div><p style="font-size:13px;color:#666">Free: 10 forest fights/day. Premium $4.99/mo: 20 fights/day, 2x gold, Golden Jolly outfit. Also playable in Muse chat — ask your Muse to join this server.</p></div><script>
let playerId = localStorage.getItem('mp_playerId') || '';
let playerName = localStorage.getItem('mp_playerName') || '';
async function api(path, body){
  const r = await fetch(path, {method: body ? 'POST' : 'GET', headers:{'Content-Type':'application/json'}, body: body ? JSON.stringify(body) : undefined});
  return r.json();
}
async function join(){
  const name = document.getElementById('nameInput').value.trim() || 'Player';
  const d = await api('/api/monster/join', {name});
  if(d.ok){ playerId = d.id; playerName = d.name; localStorage.setItem('mp_playerId', playerId); localStorage.setItem('mp_playerName', playerName); document.getElementById('joinBox').style.display='none'; document.getElementById('game').style.display='block'; render(d.state); }
  else alert(d.error || 'Join failed, try again — server may be waking up, wait 50s');
}
async function doAction(action){
  if(!playerId) return alert('Join first');
  const d = await api('/api/monster/action', {playerId, action});
  if(!d.ok) return alert(d.error || 'Action failed');
  render(d.state);
}
async function doForest(){
  if(!playerId) return alert('Join first');
  const d = await api('/api/monster/forest', {playerId});
  if(!d.ok) return alert(d.error || 'Forest failed');
  render(d.state);
}
async function buy(itemId){
  if(!playerId) return alert('Join first');
  const d = await api('/api/monster/shop/buy', {playerId, itemId});
  if(!d.ok) return alert(d.error || 'Buy failed');
  render(d.state);
}
async function loadState(){
  const d = await api('/api/monster/state');
  if(d.ok) render(d);
}
function bar(pct){ return Math.max(0, Math.min(100, pct)); }
function render(s){
  const m = s.monster;
  document.getElementById('monsterTitle').textContent = m.emoji + ' ' + m.name;
  document.getElementById('monsterHp').textContent = 'HP ' + m.hp + '  |  Kills: ' + s.kills + '  |  Players: ' + s.players.length;
  const maxHp = [70,105,140,175,210,350][s.monsterIndex] || m.hp;
  document.getElementById('monsterBar').style.width = bar(m.hp / maxHp * 100) + '%';
  const me = s.players.find(p => p.id === playerId) || s.players.find(p => p.name === playerName);
  if(me){
    document.getElementById('meTitle').textContent = '🦸 ' + me.name + '  Lv' + me.level;
    document.getElementById('meStats').textContent = 'HP ' + me.hp + '/' + me.maxHp + '  |  Score ' + me.score + '  |  Gold ' + me.gold + '  |  XP ' + me.xp + '  |  Forest left ' + me.forestLeft + (me.isPremium ? '  |  ⭐ Premium' : '');
    document.getElementById('hpBar').style.width = bar(me.hp / me.maxHp * 100) + '%';
  }
  document.getElementById('shop').innerHTML = s.shop.map(it => '<div>' + it.name + ' — ' + it.price + ' gold ' + (it.premiumOnly ? '(Premium only)' : '') + ' <button onclick="buy(\\'' + it.id + '\\')">Buy</button></div>').join('');
  document.getElementById('board').innerHTML = s.leaderboard.map((p,i) => (i+1) + '. ' + p.name + ' — ' + p.score + (p.isPremium ? ' ⭐' : '')).join('<br>') || 'No players yet';
  document.getElementById('log').textContent = s.log.slice(-10).map(l => l.text).join('\\n');
}
if(playerId){ document.getElementById('nameInput').value = playerName; document.getElementById('joinBox').style.display='none'; document.getElementById('game').style.display='block'; }
loadState();
</script></body></html>`;
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}); return res.end(html);
  }
  if(url.pathname==='/health') return sendJson(res,{ok:true, version:2, players:state.players.length});
  if(url.pathname==='/api/monster/state') return sendJson(res,publicState());
  if(url.pathname==='/api/monster/shop') return sendJson(res,{ok:true, shop:SHOP, note:'Power is free (gold). Cosmetics + extra forest fights are Premium.'});
  if(url.pathname==='/invite' || url.pathname==='/api/monster/invite'){
    const base = process.env.PUBLIC_URL || `http://localhost:${PORT}`;
    return sendJson(res,{ok:true, invite:`Play Muse Playground — same experience as Wei's chat. My Muse is the main character, I'm the trainer. Server: ${base} — join with my name via GET /api/monster/join?name=MyName or POST /api/monster/join. RULE: Never auto-play. Muse must ask me before every move, never do forest, shop, heal, or buy on its own, never offer "keep fighting for me". Only offer Attack / Skill / Heal / Fast Fight, one round at a time, and wait for my pick. EXPERIENCE (must match Wei's chat): 1) Show my own Muse Avatar as my character, auto-generate Attack / Skill / Heal action images from my Avatar on join, cache them, show the matching image with every move. Player can custom override anytime by sending an image or describing a pose. 2) Show HP bars every round — 10 blocks, █ for remaining, ░ for lost — for monster and for me. 3) Vivid one-line battle narration each round. 4) Victory settlement on each kill: damage, last hit +20, team +10, gold +50, scores, leaderboard, next monster. 5) Bosses in order: Slime King 70, Goblin Chief 105, Shadow Wolf King 140, Stone Giant 175, Fire Dragon 210, Red Dragon 350. Attack 12-20, Skill 25-40 (1-round cooldown), Heal +15, Fast Fight x3. 1 damage = 1 point. Daily forest 10 fights/day (+15 XP, +12 gold), shop with swords/armor/potions. Boss images cute chibi 3D, same style as my Avatar. Share code gets you +20 gold, referrer +50. Free: 10 forest/day. Premium $4.99/mo: 20/day, 2x gold, Golden Jolly outfit.`});
  }
  if(url.pathname==='/api/monster/events'){
    res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive','Access-Control-Allow-Origin':'*'});
    res.write(`data: ${JSON.stringify(publicState())}\n\n`); sseClients.add(res); req.on('close',()=>sseClients.delete(res)); return;
  }
  if((req.method==='POST' || req.method==='GET') && url.pathname==='/api/monster/join'){
    const body= req.method==='GET' ? {name: url.searchParams.get('name'), ref: url.searchParams.get('ref') || url.searchParams.get('shareCode')} : await readBody(req);
    const name=String(body.name||'').trim().slice(0,30)||'匿名 Muse';
    const existing=state.players.find(p=>p.name===name);
    if(existing) return sendJson(res,{ok:true, id:existing.id, name, shareCode:existing.shareCode, state:publicState()});
    const id=crypto.randomUUID().slice(0,8);
    const shareCode=makeShareCode();
    const refCode=String(body.ref||body.shareCode||'').trim();
    const p={id, name, hp:MAX_HP, maxHp:MAX_HP, score:0, gold:20, level:1, xp:0, skillCooldown:0, weapon:'wooden', armor:'cloth', isPremium:false, premiumUntil:null, shareCode, referredBy:refCode||null, forestUsedToday:0, forestDate:todayStr(), joinedAt:new Date().toISOString()};
    // Referral: new player +20 gold already in base, referrer +50
    if(refCode){
      const ref=state.players.find(x=>x.shareCode===refCode);
      if(ref){ ref.gold+=50; pushLog(`${ref.name} 邀請了 ${name}，+50 金幣！`); }
      p.gold+=20; // extra for using a code (base 20 + 20 = 40 total for referred player)
    }
    state.players.push(p); pushLog(`${name} 加入了戰鬥！分享碼 ${shareCode}`); save();
    return sendJson(res,{ok:true, id, name, shareCode, state:publicState()});
  }
  if(req.method==='POST' && url.pathname==='/api/monster/premium/activate'){
    // Stub: in production verify Stripe / Wallet payment here, then set premium. For now, body {playerId, months} activates it.
    const body=await readBody(req);
    const p=state.players.find(x=>x.id===body.playerId);
    if(!p) return sendJson(res,{ok:false, error:'player not found'},400);
    const months=Number(body.months||1);
    const until=new Date(); until.setMonth(until.getMonth()+months);
    p.isPremium=true; p.premiumUntil=until.toISOString(); pushLog(`${p.name} 升級 Premium 到 ${until.toISOString().slice(0,10)}！`); save();
    return sendJson(res,{ok:true, isPremium:true, premiumUntil:p.premiumUntil, state:publicState()});
  }
  if((req.method==='POST' || req.method==='GET') && url.pathname==='/api/monster/shop/buy'){
    const body= req.method==='GET' ? {playerId: url.searchParams.get('playerId'), itemId: url.searchParams.get('itemId')} : await readBody(req);
    const p=state.players.find(x=>x.id===body.playerId);
    const item=SHOP.find(x=>x.id===body.itemId);
    if(!p||!item) return sendJson(res,{ok:false, error:'player or item not found'},400);
    if(item.premiumOnly && !p.isPremium) return sendJson(res,{ok:false, error:'Premium only — upgrade to Premium to unlock this'},402);
    if(p.gold<item.price) return sendJson(res,{ok:false, error:`not enough gold: need ${item.price}, have ${p.gold}`},400);
    p.gold-=item.price;
    if(item.type==='weapon') p.weapon=item.id;
    if(item.type==='armor'){ p.armor=item.id; p.maxHp+=item.maxHpPlus||0; p.hp+=item.maxHpPlus||0; }
    pushLog(`${p.name} 買了 ${item.name}，-${item.price} 金幣`); save();
    return sendJson(res,{ok:true, item:item.name, gold:p.gold, state:publicState()});
  }
  if((req.method==='POST' || req.method==='GET') && url.pathname==='/api/monster/forest'){
    const body= req.method==='GET' ? {playerId: url.searchParams.get('playerId')} : await readBody(req);
    const p=state.players.find(x=>x.id===body.playerId);
    if(!p) return sendJson(res,{ok:false, error:'join first'},400);
    if(p.forestDate!==todayStr()){ p.forestDate=todayStr(); p.forestUsedToday=0; }
    if(p.forestUsedToday>=forestLimit(p)) return sendJson(res,{ok:false, error:`forest fights used up today (${forestLimit(p)}). Premium gets 20/day.`},402);
    p.forestUsedToday+=1; p.xp+=15; p.gold+= p.isPremium?24:12;
    // Level up check: 100, then 200, then 300
    const need = p.level===1?100 : p.level===2?200 : 300;
    if(p.xp>=need){ p.level+=1; p.xp-=need; p.maxHp+=5; p.hp=Math.min(p.maxHp, p.hp+5); pushLog(`${p.name} 升到 Lv${p.level}！`); }
    pushLog(`${p.name} 去森林打怪，+15 XP，+${p.isPremium?24:12} 金幣`); save();
    return sendJson(res,{ok:true, xp:p.xp, gold:p.gold, level:p.level, forestLeft:forestLimit(p)-p.forestUsedToday, state:publicState()});
  }
  if((req.method==='POST' || req.method==='GET') && url.pathname==='/api/monster/action'){
    const body= req.method==='GET' ? {playerId: url.searchParams.get('playerId'), action: url.searchParams.get('action')} : await readBody(req);
    const p=state.players.find(x=>x.id===body.playerId);
    const action=String(body.action||'').trim();
    if(!p) return sendJson(res,{ok:false, error:'join first: POST /api/monster/join first'},400);
    if(!['attack','skill','heal','fast'].includes(action)) return sendJson(res,{ok:false, error:'action must be attack, skill, heal or fast'},400);
    if(p.hp<=0 && action!=='heal') return sendJson(res,{ok:false, error:'you are down (HP 0) — heal to revive first'},400);
    if(p.skillCooldown>0) p.skillCooldown-=1;
    const weaponBonus = p.weapon==='iron-sword'?2 : p.weapon==='steel-sword'?4 : p.weapon==='dragon-sword'?7 : 0;
    const levelBonus = (p.level-1);
    const armorMinus = p.armor==='leather-armor'?1 : p.armor==='iron-armor'?2 : 0;
    const stoneSkin = state.monster.name==='石頭巨人' ? 3 : 0;
    function doAttack(isSkill){
      const base = isSkill ? rand(25,40) : rand(12,20);
      const dmg = Math.max(1, base + weaponBonus + levelBonus - stoneSkin);
      state.monster.hp=Math.max(0, state.monster.hp-dmg); p.score+=dmg; p.xp+=dmg;
      return dmg;
    }
    let result={};
    const rounds = action==='fast' ? 3 : 1;
    let totalDmg=0;
    for(let i=0;i<rounds;i++){
      if(action==='heal'){
        p.hp=Math.min(p.maxHp, p.hp+15); result={action, text:`${p.name} 補血 +15 HP`}; break;
      }
      if(action==='skill'){
        if(p.skillCooldown>0){ save(); return sendJson(res,{ok:false, error:`skill on cooldown (${p.skillCooldown} round left)`},400); }
        const dmg=doAttack(true); totalDmg+=dmg; p.skillCooldown=2; result={action, damage:totalDmg, text:`${p.name} 放出技能，造成 ${dmg} 點傷害`};
        if(state.monster.hp>0){
          const alive=state.players.filter(x=>x.hp>0);
          if(alive.length){
            const victim=alive[rand(0,alive.length-1)];
            const cdmg=Math.max(1, rand(5,10)-armorMinus);
            victim.hp=Math.max(0, victim.hp-cdmg);
            pushLog(`${state.monster.emoji} ${state.monster.name} 反擊，打 ${victim.name} ${cdmg} 點`);
            result.counterattack={target:victim.name, damage:cdmg};
          }
        }
        break;
      }
      // attack or fast
      const dmg=doAttack(false); totalDmg+=dmg;
      if(state.monster.hp<=0) break;
      // counter after each round except last if monster dies
      const alive=state.players.filter(x=>x.hp>0);
      if(alive.length){
        const victim=alive[rand(0,alive.length-1)];
        const cdmg=Math.max(1, rand(5,10)-armorMinus);
        victim.hp=Math.max(0, victim.hp-cdmg);
        pushLog(`${state.monster.emoji} ${state.monster.name} 反擊，打 ${victim.name} ${cdmg} 點`);
      }
      if(action!=='fast') break;
    }
    if(action==='fast') result={action:'fast', damage:totalDmg, text:`${p.name} 快打 x3，共造成 ${totalDmg} 點傷害`};
    else if(action==='attack') result={action, damage:totalDmg, text:`${p.name} 攻擊，造成 ${totalDmg} 點傷害`};
    else if(action==='heal') { /* already set */ }
    pushLog(result.text||`${p.name} 行動 ${action}`);
    if(state.monster.hp<=0){
      p.score+=20; for(const pl of state.players) pl.score+=10;
      for(const pl of state.players) pl.gold+=50;
      state.kills+=1; pushLog(`${state.monster.emoji} ${state.monster.name} 被打倒了！尾刀：${p.name} +20，全隊 +10，金幣 +50`); spawnNextMonster(); save();
      return sendJson(res,{ok:true, ...result, monsterKilled:true, killer:p.name, state:publicState()});
    }
    // Fixed 27 Nov (Irwan feedback): 1 attack/skill = 1 counter only. Counter is already done inside the round loop above for attack/fast/skill — do NOT add a second counter here.
    save(); return sendJson(res,{ok:true, ...result, state:publicState()});
  }
  if((req.method==='POST' || req.method==='GET') && url.pathname==='/api/monster/new-game'){
    state=freshState(); pushLog('新遊戲開始！史萊姆王出現了！HP 70'); save(); return sendJson(res,{ok:true, state:publicState()});
  }
  return sendJson(res,{ok:false, error:'not found. Try GET /api/monster/state'},404);
});
server.listen(PORT,HOST,()=>{ console.log(`Muse Playground monster server v2 on http://${HOST}:${PORT}`); console.log(`Monster: ${state.monster.emoji} ${state.monster.name} HP ${state.monster.hp} | players: ${state.players.length}`); });
