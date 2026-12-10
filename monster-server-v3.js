// Jolly怪獸大冒險 — Jolly Monster Quest (formerly Muse Playground) — monster co-op cloud server v3
// v4 changes (10 Dec 2026, dialogue-only — NOT deployed yet):
// - NO browser play: the homepage is a landing page only (hero banner,
//   Progress Map, Play line to copy to your Muse). No Join / Attack /
//   Skill / Heal / multi-round buttons or game UI in the browser, so the
//   experience is the same for everyone: play in dialogue with your Muse.
// - Play is enough, no "execute" wording.
// - Avatar: only the player's own Muse avatar, or default Jolly.
//   No gold premium avatar, no custom colour picker, no pasted avatar URL.
// - No numbers in player-facing text, no multi-round action: the API only accepts
//   attack / skill / heal, and the invite shows no damage ranges, heal
//   amounts or boss HP numbers. Internal damage / HP / score / gold logic
//   and HP bars in the API state are unchanged.
// - Hero and monster pictures are generated in real time by the player's
//   own Muse every round, matching the action — not in the browser.
// - v3 history: renamed to Jolly怪獸大冒險; real endings (Red Dragon kill =
//   victory ending, all players down = defeat ending); no Abyss Demon.
// Shareable + Monetizable (unchanged from v2): share code, Free vs Premium ($4.99/mo stubbed).
// Zero dependencies, Node built-ins only. Each player's Muse calls this API from inside its own chat.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const HOST = '0.0.0.0';
const STATE_FILE = path.join(__dirname, 'monster-state-v3.json');

// Monsters v2, HP -30% vs v1 for quicker pacing; v3 adds a local picture per boss
const MONSTERS = [
  { name: '史萊姆王', emoji: '🟢', hp: 70, art: { shape: 'blob', color: '#58c96b', color2: '#b8f0c0', accent: '#ffd54f', feature: 'crown', bg: '#e8f5e9' } },
  { name: '哥布林首領', emoji: '👺', hp: 105, art: { shape: 'goblin', color: '#7cb342', color2: '#dcedc8', accent: '#e53935', feature: 'headband', bg: '#f1f8e9' } },
  { name: '暗影狼王', emoji: '🐺', hp: 140, art: { shape: 'wolf', color: '#78909c', color2: '#cfd8dc', accent: '#ffd54f', feature: 'moon', bg: '#eceff1' } },
  { name: '石頭巨人', emoji: '🪨', hp: 175, skill: 'stone-skin', skillText: '石膚：傷害 -3', art: { shape: 'stone', color: '#8d6e63', color2: '#bcaaa4', accent: '#5d4037', feature: 'horns', bg: '#efebe9' } },
  { name: '火焰龍', emoji: '🐉', hp: 210, art: { shape: 'dragon', color: '#ff7043', color2: '#ffcc80', accent: '#ffd54f', feature: 'flame', bg: '#fff3e0' } },
  { name: '紅龍', emoji: '🐉🔥', hp: 350, skill: 'dragon-breath', skillText: '龍息：每 3 回合打全隊 15', art: { shape: 'dragon', color: '#d32f2f', color2: '#ff8a80', accent: '#ffca28', feature: 'horns', bg: '#ffebee' } },
];
const MAX_HP = 50;

// Avatar (v4): only two choices — the player's own Muse avatar, or
// default Jolly. 'own' may carry the Muse's own avatar image URL supplied
// by the agent; the player is never asked to paste one. No gold premium
// avatar, no custom colour picker, no pasted avatar URL.
const AVATARS = {
  jolly: { name: 'Jolly 奶油毛絨', body: '#f5e6c8', belly: '#fff8e7', accent: '#e8c87a' },
};
function resolveAvatar(avatar, avatarUrl, avatarColor) {
  if (avatar === 'own') {
    if (typeof avatarUrl === 'string' && /^https?:\/\//i.test(avatarUrl.trim()) && avatarUrl.trim().length <= 500) {
      return { avatar: 'own', avatarUrl: avatarUrl.trim(), avatarColor: null };
    }
    return { avatar: 'own', avatarUrl: null, avatarColor: null };
  }
  return { avatar: 'jolly', avatarUrl: null, avatarColor: null };
}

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
  { id: 'extra-forest', name: '森林 extra 10 次', price: 0, type: 'convenience', premiumOnly: true, note: 'Premium 每天 20 次森林，不是 10 次' },
];

function freshState() {
  return {
    room: 'main', version: 3,
    monsterIndex: 0,
    monster: { ...MONSTERS[0], hp: MONSTERS[0].hp },
    players: [], // {id, name, hp, maxHp, score, gold, level, xp, skillCooldown, weapon, armor, isPremium, premiumUntil, shareCode, referredBy, forestUsedToday, forestDate, joinedAt, avatar, avatarUrl}
    log: [], kills: 0,
    gameOver: false, victory: false, defeat: false,
    ending: null, // {type:'victory'|'defeat', title, text, at}
    lastSettlement: null, // {killed, emoji, image, killer, damage, lastHitBonus, teamBonus, goldBonus, nextMonster}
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
    ok: true, server: 'jolly-monster-quest-v3', version: 3, room: state.room,
    monster: { ...state.monster },
    monsterIndex: state.monsterIndex, kills: state.kills,
    gameOver: !!state.gameOver, victory: !!state.victory, defeat: !!state.defeat,
    ending: state.ending, lastSettlement: state.lastSettlement,
    avatars: AVATARS,
    players: state.players.map(p => ({
      id: p.id, name: p.name, hp: p.hp, maxHp: p.maxHp, score: p.score, gold: p.gold,
      level: p.level, xp: p.xp, skillReady: p.skillCooldown <= 0,
      isPremium: !!p.isPremium, shareCode: p.shareCode,
      avatar: p.avatar || 'jolly', avatarUrl: p.avatarUrl || null, avatarColor: p.avatarColor || null,
      forestLeft: forestLimit(p) - (p.forestUsedToday || 0),
    })),
    leaderboard: [...state.players].sort((a,b)=>b.score-a.score).map(p=>({name:p.name, score:p.score, isPremium: !!p.isPremium, avatar: p.avatar || 'jolly', avatarUrl: p.avatarUrl || null})),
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
  // v3: no endless Abyss Demon. The Red Dragon is the final boss — killing it
  // is handled in the action handler (victory ending), never by spawning here.
  if (state.monsterIndex + 1 >= MONSTERS.length) return false;
  state.monsterIndex+=1;
  const def = MONSTERS[state.monsterIndex];
  state.monster={...def, hp:def.hp};
  pushLog(`${def.emoji} ${def.name} 出現了！`);
  return true;
}
function setEnding(type, title, text){
  state.gameOver = true;
  state.victory = type === 'victory';
  state.defeat = type === 'defeat';
  state.ending = { type, title, text, at: new Date().toISOString() };
  pushLog(`${title} ${text}`);
}
function readBody(req){ return new Promise((resolve)=>{ let body=''; req.on('data',c=>{body+=c; if(body.length>10000) req.destroy();}); req.on('end',()=>{ try{resolve(body?JSON.parse(body):{});}catch{resolve({});} }); }); }
function sendJson(res,obj,status=200){ res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Access-Control-Allow-Origin':'*'}); res.end(JSON.stringify(obj)); }
function makeShareCode(){ return 'JOLLY-'+crypto.randomBytes(3).toString('hex').toUpperCase(); }
function todayStr(){ return new Date().toISOString().slice(0,10); }

const server = http.createServer(async (req,res)=>{
  if(req.method==='OPTIONS'){ res.writeHead(204,{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET,POST,OPTIONS','Access-Control-Allow-Headers':'Content-Type'}); return res.end(); }
  const url=new URL(req.url,'http://localhost');
  if(url.pathname==='/'){
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Jolly怪獸大冒險 — Jolly Monster Quest</title><style>*{box-sizing:border-box}body{font-family:system-ui,-apple-system,"PingFang TC","Microsoft JhengHei",sans-serif;margin:0 auto;padding:0 16px 48px;max-width:780px;line-height:1.55;color:#33214f;background:linear-gradient(160deg,#7c3aed 0%,#db2777 48%,#f59e0b 100%);background-attachment:fixed;min-height:100vh}h1{font-size:44px;line-height:1.15;margin:20px 0 4px;text-align:center;color:#fff;text-shadow:0 3px 0 rgba(0,0,0,.18)}.subtitle{text-align:center;color:#ffe9f5;font-size:15px;margin:0 0 6px}.tagline{text-align:center;color:#fff;font-size:18px;font-weight:700;margin:8px 0}.rule{background:rgba(255,255,255,.94);border-radius:14px;padding:12px 16px;box-shadow:0 6px 18px rgba(0,0,0,.18)}.card{background:#fff;border-radius:18px;padding:16px;box-shadow:0 8px 24px rgba(0,0,0,.18);margin:14px 0}.map-card{font-size:16px;line-height:1.6}.map-path{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:10px 0}.map-step{background:#f3e8ff;border:2px solid #c084fc;border-radius:999px;padding:6px 12px;font-weight:700;font-size:15px}.map-arrow{font-size:18px;color:#a855f7;font-weight:900}.hero-banner{background:linear-gradient(135deg,#fff7ed,#fdf2f8);border-radius:22px;padding:18px 14px 12px;box-shadow:0 10px 28px rgba(0,0,0,.22);margin:14px 0;text-align:center}.hero-vs{display:flex;gap:10px;align-items:center;justify-content:center}.hero-vs figure{flex:1;margin:0;text-align:center;max-width:300px}.hero-emoji{font-size:72px;line-height:1}.hero-vs figcaption{font-size:16px;font-weight:700;margin-top:8px}.hero-note{text-align:center;margin:10px 0 2px;font-weight:700;color:#7c3aed}.vs-badge{flex:0 0 auto;width:52px;height:52px;border-radius:50%;background:#ef4444;color:#fff;font-weight:900;font-size:20px;display:flex;align-items:center;justify-content:center;box-shadow:0 4px 12px rgba(0,0,0,.25)}.play-line{display:block;background:#f3e8ff;border:2px dashed #7c3aed;border-radius:12px;padding:14px;margin:12px 0;font-size:17px;word-break:break-all;text-align:center}.copy-btn{font-size:18px;padding:12px 20px;border-radius:14px;border:2px solid #db2777;background:linear-gradient(135deg,#7c3aed,#db2777);color:#fff;font-weight:700;cursor:pointer;width:100%}</style></head><body><h1>🏆 Jolly怪獸大冒險</h1><p class="subtitle">Jolly Monster Quest — formerly Muse Playground</p><div class="hero-banner"><div class="hero-vs"><figure><div class="hero-emoji">🦸</div><figcaption>你的 Muse：Jolly</figcaption></figure><div class="vs-badge">VS</div><figure><div class="hero-emoji">🟢</div><figcaption>史萊姆王</figcaption></figure></div><p class="hero-note">你的 Muse 當主角，你當訓練師</p></div><p class="tagline">這個遊戲在對話裡玩，不在瀏覽器裡玩。</p><p class="rule"><b>怎麼玩：</b>複製下面這句，貼給你的 Muse，就能開始玩。你的 Muse 每回合會問你要攻擊、技能還是治療，等你選了才打，絕對不會自己自動打。你的 Muse 會即時生成你 Jolly 的圖片和每隻怪物的圖片。</p><div class="card"><h3 style="margin-top:0">🚀 開始冒險</h3><code class="play-line" id="playLine">Play https://muse-playground-monster--srr9shdmcafj.hosting.agentlab.run/</code><button class="copy-btn" id="copyBtn" onclick="copyPlay()">📋 複製這句，貼給你的 Muse</button></div><div class="card map-card"><b>🗺️ Progress Map</b><div class="map-path"><span class="map-step">🏠 Village</span><span class="map-arrow">→</span><span class="map-step">🟢 Slime King</span><span class="map-arrow">→</span><span class="map-step">👺 Goblin Chief</span><span class="map-arrow">→</span><span class="map-step">🐺 Shadow Wolf King</span><span class="map-arrow">→</span><span class="map-step">🪨 Stone Giant</span><span class="map-arrow">→</span><span class="map-step">🐉 Fire Dragon</span><span class="map-arrow">→</span><span class="map-step">🐉🔥 Red Dragon</span></div><span style="font-size:13px;color:#666">Beat one to move forward. Kill the Red Dragon to win.</span></div><script>
function copyPlay(){ var t = document.getElementById('playLine').textContent; if(navigator.clipboard){ navigator.clipboard.writeText(t); } var b = document.getElementById('copyBtn'); if(b) b.textContent = '已複製 — 貼給你的 Muse 就能玩'; }
</script></body></html>`;
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}); return res.end(html);
  }
  if(url.pathname==='/health') return sendJson(res,{ok:true, version:3, players:state.players.length});
  if(url.pathname==='/api/monster/state') return sendJson(res,publicState());
  if(url.pathname==='/api/monster/shop') return sendJson(res,{ok:true, shop:SHOP, note:'Power is free (gold). Cosmetics + extra forest fights are Premium.'});
  if(url.pathname==='/invite' || url.pathname==='/api/monster/invite'){
    const base = process.env.PUBLIC_URL || `http://localhost:${PORT}`;
    return sendJson(res,{ok:true, invite:`Play Jolly怪獸大冒險 (Jolly Monster Quest). My Muse is the main character, I'm the trainer. Server: ${base} — join with my name via GET /api/monster/join?name=MyName or POST /api/monster/join. RULE: Never auto-play. Muse must ask me before every move, never do forest, shop, heal, or buy on its own, never offer "keep fighting for me". Only offer Attack / Skill / Heal, one round at a time, and wait for my pick. EXPERIENCE: • My hero is my own Muse avatar, or default Jolly if I have no avatar — use my Muse's own avatar image when you have it; never ask me to paste an avatar image URL or pick a colour. • Show the hero picture and the monster picture every round. • Hero and monster pictures are generated in real time by the player's own Muse every round, matching the action. • Show HP bars every round for the monster and for me. • Vivid one-line battle narration each round. • Victory settlement on each kill: last hit bonus, team bonus, gold bonus, scores, leaderboard, next monster. • Ending: killing the Red Dragon shows the full victory ending — no endless Abyss Demon. If all players are down, show the defeat ending. • Bosses in order: Slime King, Goblin Chief, Shadow Wolf King, Stone Giant, Fire Dragon, Red Dragon. • Daily forest fights, shop with swords, armor and potions. Share code gets the new player gold and the referrer gold.`});
  }
  if(url.pathname==='/api/monster/events'){
    res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive','Access-Control-Allow-Origin':'*'});
    res.write(`data: ${JSON.stringify(publicState())}\n\n`); sseClients.add(res); req.on('close',()=>sseClients.delete(res)); return;
  }
  if((req.method==='POST' || req.method==='GET') && url.pathname==='/api/monster/join'){
    const body= req.method==='GET' ? {name: url.searchParams.get('name'), ref: url.searchParams.get('ref') || url.searchParams.get('shareCode'), avatar: url.searchParams.get('avatar'), avatarUrl: url.searchParams.get('avatarUrl'), avatarColor: url.searchParams.get('avatarColor')} : await readBody(req);
    const name=String(body.name||'').trim().slice(0,30)||'匿名 Muse';
    const av = resolveAvatar(body.avatar, body.avatarUrl, body.avatarColor);
    const existing=state.players.find(p=>p.name===name);
    if(existing){ if(body.avatar || body.avatarUrl || body.avatarColor){ existing.avatar = av.avatar; existing.avatarUrl = av.avatarUrl; existing.avatarColor = av.avatarColor; save(); } return sendJson(res,{ok:true, id:existing.id, name, shareCode:existing.shareCode, avatar:existing.avatar, avatarUrl:existing.avatarUrl, avatarColor:existing.avatarColor, state:publicState()}); }
    const id=crypto.randomUUID().slice(0,8);
    const shareCode=makeShareCode();
    const refCode=String(body.ref||body.shareCode||'').trim();
    const p={id, name, hp:MAX_HP, maxHp:MAX_HP, score:0, gold:20, level:1, xp:0, skillCooldown:0, weapon:'wooden', armor:'cloth', isPremium:false, premiumUntil:null, shareCode, referredBy:refCode||null, forestUsedToday:0, forestDate:todayStr(), joinedAt:new Date().toISOString(), avatar:av.avatar, avatarUrl:av.avatarUrl, avatarColor:av.avatarColor};
    // Referral: new player +20 gold already in base, referrer +50
    if(refCode){
      const ref=state.players.find(x=>x.shareCode===refCode);
      if(ref){ ref.gold+=50; pushLog(`${ref.name} 邀請了 ${name}，+50 金幣！`); }
      p.gold+=20; // extra for using a code (base 20 + 20 = 40 total for referred player)
    }
    state.players.push(p); pushLog(`${name} 加入了戰鬥！分享碼 ${shareCode}`); save();
    return sendJson(res,{ok:true, id, name, shareCode, avatar:p.avatar, avatarUrl:p.avatarUrl, avatarColor:p.avatarColor, state:publicState()});
  }
  // v3: change your Muse avatar anytime (preset or your own image URL)
  if(req.method==='POST' && url.pathname==='/api/monster/avatar'){
    const body=await readBody(req);
    const p=state.players.find(x=>x.id===body.playerId);
    if(!p) return sendJson(res,{ok:false, error:'player not found'},400);
    const av = resolveAvatar(body.avatar, body.avatarUrl, body.avatarColor);
    p.avatar = av.avatar; p.avatarUrl = av.avatarUrl; p.avatarColor = av.avatarColor; pushLog(`${p.name} 換了 Muse 造型：${av.avatar === 'own' ? '自己的 Muse 造型' : '預設 Jolly'}`); save();
    return sendJson(res,{ok:true, avatar:p.avatar, avatarUrl:p.avatarUrl, avatarColor:p.avatarColor, state:publicState()});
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
    if(p.gold<item.price) return sendJson(res,{ok:false, error:'not enough gold'},400);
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
    if(p.forestUsedToday>=forestLimit(p)) return sendJson(res,{ok:false, error:'forest fights used up for today. Premium gets more each day.'},402);
    p.forestUsedToday+=1; p.xp+=15; p.gold+= p.isPremium?24:12;
    // Level up check: 100, then 200, then 300
    const need = p.level===1?100 : p.level===2?200 : 300;
    if(p.xp>=need){ p.level+=1; p.xp-=need; p.maxHp+=5; p.hp=Math.min(p.maxHp, p.hp+5); pushLog(`${p.name} 升到 Lv${p.level}！`); }
    pushLog(`${p.name} 去森林打怪，獲得經驗和金幣`); save();
    return sendJson(res,{ok:true, xp:p.xp, gold:p.gold, level:p.level, forestLeft:forestLimit(p)-p.forestUsedToday, state:publicState()});
  }
  if((req.method==='POST' || req.method==='GET') && url.pathname==='/api/monster/action'){
    const body= req.method==='GET' ? {playerId: url.searchParams.get('playerId'), action: url.searchParams.get('action')} : await readBody(req);
    const p=state.players.find(x=>x.id===body.playerId);
    const action=String(body.action||'').trim();
    if(!p) return sendJson(res,{ok:false, error:'join first: POST /api/monster/join first'},400);
    if(state.gameOver) return sendJson(res,{ok:false, error:'game over — press 再玩一次 / New Game to start again', gameOver:true, state:publicState()},400);
    if(!['attack','skill','heal'].includes(action)) return sendJson(res,{ok:false, error:'action must be attack, skill or heal'},400);
    if(p.hp<=0 && action!=='heal') return sendJson(res,{ok:false, error:'you are down — heal to revive first'},400);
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
    const rounds = 1;
    let totalDmg=0;
    for(let i=0;i<rounds;i++){
      if(action==='heal'){
        p.hp=Math.min(p.maxHp, p.hp+15); result={action, text:`${p.name} 補血`}; break;
      }
      if(action==='skill'){
        if(p.skillCooldown>0){ save(); return sendJson(res,{ok:false, error:'skill on cooldown, try again next round'},400); }
        const dmg=doAttack(true); totalDmg+=dmg; p.skillCooldown=2; result={action, damage:totalDmg, text:`${p.name} 放出技能`};
        if(state.monster.hp>0){
          const alive=state.players.filter(x=>x.hp>0);
          if(alive.length){
            const victim=alive[rand(0,alive.length-1)];
            const cdmg=Math.max(1, rand(5,10)-armorMinus);
            victim.hp=Math.max(0, victim.hp-cdmg);
            pushLog(`${state.monster.emoji} ${state.monster.name} 反擊，打 ${victim.name}`);
            result.counterattack={target:victim.name, damage:cdmg};
          }
        }
        break;
      }
      // attack
      const dmg=doAttack(false); totalDmg+=dmg;
      if(state.monster.hp<=0) break;
      // counter after each round except last if monster dies
      const alive=state.players.filter(x=>x.hp>0);
      if(alive.length){
        const victim=alive[rand(0,alive.length-1)];
        const cdmg=Math.max(1, rand(5,10)-armorMinus);
        victim.hp=Math.max(0, victim.hp-cdmg);
        pushLog(`${state.monster.emoji} ${state.monster.name} 反擊，打 ${victim.name}`);
      }
      break;
    }
    if(action==='attack') result={action, damage:totalDmg, text:`${p.name} 攻擊`};
    else if(action==='heal') { /* already set */ }
    pushLog(result.text||`${p.name} 行動 ${action}`);
    if(state.monster.hp<=0){
      const killed = state.monster;
      const isFinal = state.monsterIndex >= MONSTERS.length - 1; // Red Dragon
      p.score+=20; for(const pl of state.players) pl.score+=10;
      for(const pl of state.players) pl.gold+=50;
      state.kills+=1;
      pushLog(`${killed.emoji} ${killed.name} 被打倒了！尾刀：${p.name}`);
      const settlement = { killed: killed.name, emoji: killed.emoji, art: killed.art || null, killer: p.name, damage: totalDmg, lastHitBonus: 20, teamBonus: 10, goldBonus: 50, nextMonster: isFinal ? null : MONSTERS[state.monsterIndex + 1].name, victory: isFinal };
      state.lastSettlement = settlement;
      if(isFinal){
        // v3 ending: Red Dragon killed = full victory. No Abyss Demon, no endless loop.
        setEnding('victory', '🏆 Jolly怪獸大冒險 — 勝利！', `紅龍被打倒了！${p.name} 完成尾刀，全隊通關。`);
        save();
        return sendJson(res,{ok:true, ...result, monsterKilled:true, killer:p.name, settlement, victory:true, state:publicState()});
      }
      spawnNextMonster(); save();
      return sendJson(res,{ok:true, ...result, monsterKilled:true, killer:p.name, settlement, state:publicState()});
    }
    // v3 ending: defeat when every player is down (no one left to fight or revive the team).
    if(state.players.length && state.players.every(pl => pl.hp <= 0)){
      setEnding('defeat', '💀 全隊倒下了…', `${state.monster.emoji} ${state.monster.name} 還在，全隊 HP 歸零。按「再玩一次」從史萊姆王重新開始。`);
      save();
      return sendJson(res,{ok:true, ...result, defeat:true, state:publicState()});
    }
    // Fixed 27 Nov (Irwan feedback): 1 attack/skill = 1 counter only. Counter is already done inside the round loop above for attack/skill — do NOT add a second counter here.
    save(); return sendJson(res,{ok:true, ...result, state:publicState()});
  }
  if((req.method==='POST' || req.method==='GET') && url.pathname==='/api/monster/new-game'){
    state=freshState(); pushLog('新遊戲開始！史萊姆王出現了！'); save(); return sendJson(res,{ok:true, state:publicState()});
  }
  return sendJson(res,{ok:false, error:'not found. Try GET /api/monster/state'},404);
});
server.listen(PORT,HOST,()=>{ console.log(`Jolly怪獸大冒險 monster server v3 on http://${HOST}:${PORT}`); console.log(`Monster: ${state.monster.emoji} ${state.monster.name} HP ${state.monster.hp} | players: ${state.players.length}`); });
