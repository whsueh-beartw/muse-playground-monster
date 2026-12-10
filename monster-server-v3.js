// Jolly怪獸大冒險 — Jolly Monster Quest (formerly Muse Playground) — monster co-op cloud server v3
// v3 changes (10 Dec 2026, local only — NOT deployed):
// - Renamed to Jolly怪獸大冒險; "Muse Playground" kept only as a small subtitle.
// - Picture every round: hero picture + per-boss monster picture, served from /images/ (local files, no hotlinks).
// - Own Muse avatar: preset Jolly / Golden Jolly, or paste your own avatar image URL; stored in localStorage + player record.
// - 3 main options (Attack / Skill / Heal) as big buttons; Fast Fight is a smaller secondary button. One click = one round, no autoplay.
// - Real endings: boss-kill victory settlement banner; Red Dragon kill = full victory ending screen + New Game; all players down = defeat ending.
// - No endless Abyss Demon after the Red Dragon (v2 spawned one forever).
// Shareable + Monetizable (unchanged from v2): share code, Free vs Premium ($4.99/mo stubbed).
// Zero dependencies, Node built-ins only. Each player's Muse calls this API from inside its own chat.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const HOST = '0.0.0.0';
const STATE_FILE = path.join(__dirname, 'monster-state-v3.json');
const IMAGES_DIR = path.join(__dirname, 'images');

// Monsters v2, HP -30% vs v1 for faster pacing; v3 adds a local picture per boss
const MONSTERS = [
  { name: '史萊姆王', emoji: '🟢', hp: 70, image: 'slime-king.webp' },
  { name: '哥布林首領', emoji: '👺', hp: 105, image: 'goblin-chief.webp' },
  { name: '暗影狼王', emoji: '🐺', hp: 140, image: 'shadow-wolf.webp' },
  { name: '石頭巨人', emoji: '🪨', hp: 175, skill: 'stone-skin', skillText: '石膚：傷害 -3', image: 'stone-giant.webp' },
  { name: '火焰龍', emoji: '🐉', hp: 210, image: 'fire-dragon.webp' },
  { name: '紅龍', emoji: '🐉🔥', hp: 350, skill: 'dragon-breath', skillText: '龍息：每 3 回合打全隊 15', image: 'red-dragon.webp' },
];
const MAX_HP = 50;

// Avatar presets (v3). 'custom' = player pasted their own avatar image URL.
// NOTE: Golden Jolly is a Premium cosmetic in the shop; the preset picker lets anyone
// try it in v3 for testing — gate it behind isPremium before deploying if Wei wants that.
const AVATARS = {
  jolly: { name: 'Jolly 奶油毛絨', image: '/images/jolly.jpg' },
  golden: { name: 'Golden Jolly 金色', image: '/images/golden-jolly.webp' },
};
const ACTION_IMAGES = { attack: '/images/jolly-attack.webp', skill: '/images/jolly-skill.webp', heal: '/images/jolly-heal.webp' };
function resolveAvatar(avatar, avatarUrl) {
  if (typeof avatarUrl === 'string' && /^https?:\/\//i.test(avatarUrl.trim()) && avatarUrl.trim().length <= 500) {
    return { avatar: 'custom', avatarUrl: avatarUrl.trim() };
  }
  if (avatar === 'golden') return { avatar: 'golden', avatarUrl: AVATARS.golden.image };
  return { avatar: 'jolly', avatarUrl: AVATARS.jolly.image };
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
  { id: 'golden-jolly', name: '金色 Jolly 外型', price: 0, type: 'cosmetic', premiumOnly: true, note: 'Premium 專屬外型' },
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
    monster: { ...state.monster, imageUrl: '/images/' + (state.monster.image || 'slime-king.webp') },
    monsterIndex: state.monsterIndex, kills: state.kills,
    gameOver: !!state.gameOver, victory: !!state.victory, defeat: !!state.defeat,
    ending: state.ending, lastSettlement: state.lastSettlement,
    avatars: AVATARS,
    players: state.players.map(p => ({
      id: p.id, name: p.name, hp: p.hp, maxHp: p.maxHp, score: p.score, gold: p.gold,
      level: p.level, xp: p.xp, skillReady: p.skillCooldown <= 0,
      isPremium: !!p.isPremium, shareCode: p.shareCode,
      avatar: p.avatar || 'jolly', avatarUrl: p.avatarUrl || AVATARS.jolly.image,
      forestLeft: forestLimit(p) - (p.forestUsedToday || 0),
    })),
    leaderboard: [...state.players].sort((a,b)=>b.score-a.score).map(p=>({name:p.name, score:p.score, isPremium: !!p.isPremium, avatarUrl: p.avatarUrl || AVATARS.jolly.image})),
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
  pushLog(`${def.emoji} ${def.name} 出現了！HP ${def.hp}`);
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
  // v3: serve local images from /images/ (hero + boss pictures). No hotlinks, no external URLs.
  if(url.pathname.startsWith('/images/')){
    const file = path.resolve(IMAGES_DIR, '.' + url.pathname.slice('/images'.length));
    if(!file.startsWith(IMAGES_DIR) || !fs.existsSync(file) || !fs.statSync(file).isFile()){
      res.writeHead(404,{'Content-Type':'text/plain'}); return res.end('image not found');
    }
    const ext = path.extname(file).toLowerCase();
    const type = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'application/octet-stream';
    res.writeHead(200,{'Content-Type':type,'Cache-Control':'public, max-age=86400'}); return fs.createReadStream(file).pipe(res);
  }
  if(url.pathname==='/'){
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Jolly怪獸大冒險 — Jolly Monster Quest</title><style>body{font-family:sans-serif;max-width:600px;margin:20px auto;padding:0 16px;line-height:1.5}button{font-size:18px;padding:12px 16px;margin:6px 6px 6px 0;border-radius:10px;border:1px solid #ccc;background:#fff;cursor:pointer}button:active{background:#eee}.main-action{font-size:20px;padding:16px 20px;background:#7c3aed;color:#fff;border-color:#7c3aed}.secondary{font-size:14px;padding:8px 12px}.bar{height:20px;background:#eee;border-radius:10px;overflow:hidden}.fill{height:100%;background:#4caf50}#log{background:#f7f7f7;padding:10px;border-radius:8px;white-space:pre-wrap;font-size:14px}.battle{display:flex;gap:12px;align-items:flex-start}.battle figure{flex:1;margin:0;text-align:center}.battle img{width:100%;max-width:260px;border-radius:12px;border:1px solid #ddd}.battle figcaption{font-size:14px;margin-top:4px}#settlement{display:none;background:#fff8e1;border:1px solid #f0c040;border-radius:10px;padding:12px;margin:12px 0}#ending{display:none;background:#e8f5e9;border:1px solid #4caf50;border-radius:12px;padding:16px;margin:12px 0;text-align:center}#ending.defeat{background:#fce4ec;border-color:#e53935}.avatar-opt{display:inline-block;margin:4px 8px 4px 0;font-size:15px}.avatar-opt img{width:48px;height:48px;border-radius:8px;vertical-align:middle;border:2px solid transparent}.avatar-opt input:checked+img{border-color:#7c3aed}</style></head><body><h1>🏆 Jolly怪獸大冒險</h1><p style="font-size:14px;color:#666;margin:0">Jolly Monster Quest — <small>formerly Muse Playground</small></p><p>Your Muse is the hero, you are the trainer. Tap to play — no login, no install.</p><p><b>Rule: No autoplay.</b> You choose every move. Muse must ask before every move and never fight, heal, shop, or grind on its own. One click = one round only.</p><div style="background:#f7f7f7;padding:12px;border-radius:8px;font-size:15px;line-height:1.8"><b>🗺️ Progress Map</b><br>🏠 Village → 🟢 1 Slime King → 👺 2 Goblin Chief → 🐺 3 Shadow Wolf King → 🪨 4 Stone Giant → 🐉 5 Fire Dragon → 🐉🔥 6 Red Dragon<br><span style="font-size:13px;color:#666">Beat one to move forward. Kill the Red Dragon to win.</span></div><div id="joinBox"><input id="nameInput" placeholder="Your name, e.g. Irwan" style="font-size:18px;padding:10px;width:60%"><br><b>你的 Muse 造型：</b><br><label class="avatar-opt"><input type="radio" name="avatar" value="jolly" checked onchange="previewAvatar()"> <img src="/images/jolly.jpg" alt="Jolly"> Jolly（預設）</label><label class="avatar-opt"><input type="radio" name="avatar" value="golden" onchange="previewAvatar()"> <img src="/images/golden-jolly.webp" alt="Golden Jolly"> Golden Jolly</label><br><input id="avatarUrlInput" placeholder="或貼你自己的 Muse 頭像圖片網址 (https://…)" style="font-size:15px;padding:10px;width:90%" oninput="previewAvatar()"><br><img id="avatarPreview" src="/images/jolly.jpg" alt="你的 Muse 預覽" style="width:96px;border-radius:12px;border:1px solid #ddd"><br><button onclick="join()">Join ⚔️</button></div><div id="game" style="display:none"><div id="settlement"></div><div id="ending"></div><div class="battle"><figure><img id="heroImg" src="/images/jolly.jpg" alt="你的 Muse"><figcaption id="heroCaption">你的 Muse</figcaption></figure><figure><img id="monsterImg" src="/images/slime-king.webp" alt="怪物"><figcaption id="monsterCaption"></figcaption></figure></div><h2 id="monsterTitle"></h2><div class="bar"><div id="monsterBar" class="fill"></div></div><p id="monsterHp"></p><h3 id="meTitle"></h3><div class="bar"><div id="hpBar" class="fill" style="background:#2196f3"></div></div><p id="meStats"></p><p id="shareCode"></p><button class="main-action" onclick="doAction('attack')">⚔️ Attack (12-20)</button><button class="main-action" onclick="doAction('skill')">🔮 Skill (25-40)</button><button class="main-action" onclick="doAction('heal')">💚 Heal +15</button><br><button class="secondary" onclick="doAction('fast')">⚡ Fast Fight x3</button><button onclick="doForest()">🌲 Forest Fight</button><button onclick="loadState()">🔄 Refresh</button><h3>🎨 換造型（隨時可換）</h3><p><label class="avatar-opt"><input type="radio" name="avatar2" value="jolly" checked> <img src="/images/jolly.jpg" alt="Jolly"> Jolly</label><label class="avatar-opt"><input type="radio" name="avatar2" value="golden"> <img src="/images/golden-jolly.webp" alt="Golden Jolly"> Golden Jolly</label><br><input id="avatarUrlInput2" placeholder="或貼你自己的 Muse 頭像圖片網址 (https://…)" style="font-size:15px;padding:10px;width:90%"><button onclick="changeAvatar()">換造型</button></p><h3>🛒 Shop</h3><div id="shop"></div><h3>🏆 Leaderboard</h3><div id="board"></div><h3>📜 Log</h3><div id="log"></div><p style="font-size:13px;color:#666">Free: 10 forest fights/day. Premium $4.99/mo: 20 fights/day, 2x gold, Golden Jolly outfit. Also playable in Muse chat — ask your Muse to join this server.</p></div><script>
let playerId = localStorage.getItem('jolly_playerId') || localStorage.getItem('mp_playerId') || '';
let playerName = localStorage.getItem('jolly_playerName') || localStorage.getItem('mp_playerName') || '';
let myAvatar = localStorage.getItem('jolly_avatar') || 'jolly';
let myAvatarUrl = localStorage.getItem('jolly_avatarUrl') || '/images/jolly.jpg';
let lastAction = '';
function pickedAvatar(group){
  const sel = document.querySelector('input[name="' + group + '"]:checked');
  return sel ? sel.value : 'jolly';
}
function previewAvatar(){
  const url = document.getElementById('avatarUrlInput').value.trim();
  document.getElementById('avatarPreview').src = url || (pickedAvatar('avatar') === 'golden' ? '/images/golden-jolly.webp' : '/images/jolly.jpg');
}
async function api(path, body){
  const r = await fetch(path, {method: body ? 'POST' : 'GET', headers:{'Content-Type':'application/json'}, body: body ? JSON.stringify(body) : undefined});
  return r.json();
}
async function join(){
  const name = document.getElementById('nameInput').value.trim() || 'Player';
  const avatarUrl = document.getElementById('avatarUrlInput').value.trim();
  const d = await api('/api/monster/join', {name, avatar: pickedAvatar('avatar'), avatarUrl});
  if(d.ok){ playerId = d.id; playerName = d.name; myAvatar = d.avatar || 'jolly'; myAvatarUrl = d.avatarUrl || '/images/jolly.jpg'; localStorage.setItem('jolly_playerId', playerId); localStorage.setItem('jolly_playerName', playerName); localStorage.setItem('jolly_avatar', myAvatar); localStorage.setItem('jolly_avatarUrl', myAvatarUrl); document.getElementById('joinBox').style.display='none'; document.getElementById('game').style.display='block'; render(d.state); }
  else alert(d.error || 'Join failed, try again — server may be waking up, wait 50s');
}
async function changeAvatar(){
  if(!playerId) return alert('Join first');
  const avatarUrl = document.getElementById('avatarUrlInput2').value.trim();
  const d = await api('/api/monster/avatar', {playerId, avatar: pickedAvatar('avatar2'), avatarUrl});
  if(!d.ok) return alert(d.error || 'Change avatar failed');
  myAvatar = d.avatar; myAvatarUrl = d.avatarUrl; localStorage.setItem('jolly_avatar', myAvatar); localStorage.setItem('jolly_avatarUrl', myAvatarUrl); render(d.state);
}
async function newGame(){
  const d = await api('/api/monster/new-game', {});
  if(!d.ok) return alert(d.error || 'New game failed');
  lastAction = ''; render(d.state);
}
async function doAction(action){
  if(!playerId) return alert('Join first');
  lastAction = action;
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
  // Picture every round: monster picture + hero (avatar) picture, always shown.
  const monsterImg = document.getElementById('monsterImg');
  monsterImg.src = m.imageUrl || ('/images/' + (m.image || 'slime-king.webp'));
  monsterImg.alt = m.name;
  document.getElementById('monsterCaption').textContent = m.emoji + ' ' + m.name + ' HP ' + m.hp;
  const me = s.players.find(p => p.id === playerId) || s.players.find(p => p.name === playerName);
  const heroImg = document.getElementById('heroImg');
  if(me){
    myAvatar = me.avatar || myAvatar; myAvatarUrl = me.avatarUrl || myAvatarUrl;
    document.getElementById('meTitle').textContent = '🦸 ' + me.name + '  Lv' + me.level;
    document.getElementById('meStats').textContent = 'HP ' + me.hp + '/' + me.maxHp + '  |  Score ' + me.score + '  |  Gold ' + me.gold + '  |  XP ' + me.xp + '  |  Forest left ' + me.forestLeft + (me.isPremium ? '  |  ⭐ Premium' : '');
    document.getElementById('hpBar').style.width = bar(me.hp / me.maxHp * 100) + '%';
    document.getElementById('shareCode').textContent = '你的分享碼：' + me.shareCode + ' — 朋友用它加入，你 +50 金幣、他 +20 金幣';
    document.getElementById('heroCaption').textContent = '🦸 ' + me.name + '（' + (me.avatar === 'custom' ? '自訂造型' : me.avatar === 'golden' ? 'Golden Jolly' : 'Jolly') + '）';
  }
  // Hero picture: the action image (attack/skill/heal) for the default Jolly avatar, else the avatar itself.
  if (me && myAvatar === 'jolly' && lastAction && ['attack','skill','heal'].includes(lastAction)) {
    heroImg.src = {attack:'/images/jolly-attack.webp', skill:'/images/jolly-skill.webp', heal:'/images/jolly-heal.webp'}[lastAction];
  } else {
    heroImg.src = (me && me.avatarUrl) || myAvatarUrl || '/images/jolly.jpg';
  }
  heroImg.alt = me ? me.name + ' 的 Muse' : '你的 Muse';
  // Boss-kill victory settlement banner (v3 ending, part 1)
  const st = document.getElementById('settlement');
  if(s.lastSettlement && !s.gameOver){
    const x = s.lastSettlement;
    st.style.display = 'block';
    st.innerHTML = '<b>🎉 勝利結算：' + x.emoji + ' ' + x.killed + ' 被打倒了！</b><br>尾刀：' + x.killer + ' +' + x.lastHitBonus + ' 分 &nbsp; 全隊 +' + x.teamBonus + ' 分 &nbsp; 金幣 +' + x.goldBonus + '<br>下一隻：' + (x.nextMonster || '—');
  } else { st.style.display = 'none'; }
  // Full ending screen (v3 ending, part 2): victory over the Red Dragon, or defeat.
  const end = document.getElementById('ending');
  if(s.gameOver && s.ending){
    end.style.display = 'block';
    end.className = s.ending.type === 'defeat' ? 'defeat' : '';
    const board = s.leaderboard.map((p,i) => (i+1) + '. ' + p.name + ' — ' + p.score + ' 分').join('<br>') || '還沒有玩家';
    end.innerHTML = '<h2>' + s.ending.title + '</h2><p>' + s.ending.text + '</p><p>🏆 最終分數<br>' + board + '</p><p>總擊殺：' + s.kills + '</p><button onclick="newGame()" style="font-size:20px">🔄 再玩一次 / New Game</button>';
  } else { end.style.display = 'none'; }
  document.getElementById('shop').innerHTML = s.shop.map(it => '<div>' + it.name + ' — ' + it.price + ' gold ' + (it.premiumOnly ? '(Premium only)' : '') + ' <button onclick="buy(\\'' + it.id + '\\')">Buy</button></div>').join('');
  document.getElementById('board').innerHTML = s.leaderboard.map((p,i) => (i+1) + '. ' + p.name + ' — ' + p.score + (p.isPremium ? ' ⭐' : '')).join('<br>') || 'No players yet';
  document.getElementById('log').textContent = s.log.slice(-10).map(l => l.text).join('\\n');
}
if(playerId){ document.getElementById('nameInput').value = playerName; if(/^https?:\/\//.test(myAvatarUrl)) document.getElementById('avatarUrlInput').value = myAvatarUrl; document.querySelectorAll('input[name="avatar"]').forEach(r => { r.checked = (r.value === myAvatar); }); previewAvatar(); document.getElementById('joinBox').style.display='none'; document.getElementById('game').style.display='block'; }
loadState();
</script></body></html>`;
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}); return res.end(html);
  }
  if(url.pathname==='/health') return sendJson(res,{ok:true, version:3, players:state.players.length});
  if(url.pathname==='/api/monster/state') return sendJson(res,publicState());
  if(url.pathname==='/api/monster/shop') return sendJson(res,{ok:true, shop:SHOP, note:'Power is free (gold). Cosmetics + extra forest fights are Premium.'});
  if(url.pathname==='/invite' || url.pathname==='/api/monster/invite'){
    const base = process.env.PUBLIC_URL || `http://localhost:${PORT}`;
    return sendJson(res,{ok:true, invite:`Play Jolly怪獸大冒險 (Jolly Monster Quest) — same experience as Wei's chat. My Muse is the main character, I'm the trainer. Server: ${base} — join with my name via GET /api/monster/join?name=MyName or POST /api/monster/join. RULE: Never auto-play. Muse must ask me before every move, never do forest, shop, heal, or buy on its own, never offer "keep fighting for me". Only offer Attack / Skill / Heal / Fast Fight, one round at a time, and wait for my pick. EXPERIENCE (must match Wei's chat): 1) Show my own Muse Avatar as my character — pick Jolly, Golden Jolly, or paste my own avatar image URL on join, change it anytime; show the hero picture and the monster picture every round. 2) Show HP bars every round — 10 blocks, █ for remaining, ░ for lost — for monster and for me. 3) Vivid one-line battle narration each round. 4) Victory settlement on each kill: damage, last hit +20, team +10, gold +50, scores, leaderboard, next monster. 5) Ending: killing the Red Dragon shows the full victory ending (final scores, leaderboard, New Game button) — no endless Abyss Demon. If all players are down, show the defeat ending. 6) Bosses in order: Slime King 70, Goblin Chief 105, Shadow Wolf King 140, Stone Giant 175, Fire Dragon 210, Red Dragon 350. Attack 12-20, Skill 25-40 (1-round cooldown), Heal +15, Fast Fight x3. 1 damage = 1 point. Daily forest 10 fights/day (+15 XP, +12 gold), shop with swords/armor/potions. Boss images cute chibi 3D, same style as my Avatar. Share code gets you +20 gold, referrer +50. Free: 10 forest/day. Premium $4.99/mo: 20/day, 2x gold, Golden Jolly outfit.`});
  }
  if(url.pathname==='/api/monster/events'){
    res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive','Access-Control-Allow-Origin':'*'});
    res.write(`data: ${JSON.stringify(publicState())}\n\n`); sseClients.add(res); req.on('close',()=>sseClients.delete(res)); return;
  }
  if((req.method==='POST' || req.method==='GET') && url.pathname==='/api/monster/join'){
    const body= req.method==='GET' ? {name: url.searchParams.get('name'), ref: url.searchParams.get('ref') || url.searchParams.get('shareCode'), avatar: url.searchParams.get('avatar'), avatarUrl: url.searchParams.get('avatarUrl')} : await readBody(req);
    const name=String(body.name||'').trim().slice(0,30)||'匿名 Muse';
    const av = resolveAvatar(body.avatar, body.avatarUrl);
    const existing=state.players.find(p=>p.name===name);
    if(existing){ if(body.avatar || body.avatarUrl){ existing.avatar = av.avatar; existing.avatarUrl = av.avatarUrl; save(); } return sendJson(res,{ok:true, id:existing.id, name, shareCode:existing.shareCode, avatar:existing.avatar, avatarUrl:existing.avatarUrl, state:publicState()}); }
    const id=crypto.randomUUID().slice(0,8);
    const shareCode=makeShareCode();
    const refCode=String(body.ref||body.shareCode||'').trim();
    const p={id, name, hp:MAX_HP, maxHp:MAX_HP, score:0, gold:20, level:1, xp:0, skillCooldown:0, weapon:'wooden', armor:'cloth', isPremium:false, premiumUntil:null, shareCode, referredBy:refCode||null, forestUsedToday:0, forestDate:todayStr(), joinedAt:new Date().toISOString(), avatar:av.avatar, avatarUrl:av.avatarUrl};
    // Referral: new player +20 gold already in base, referrer +50
    if(refCode){
      const ref=state.players.find(x=>x.shareCode===refCode);
      if(ref){ ref.gold+=50; pushLog(`${ref.name} 邀請了 ${name}，+50 金幣！`); }
      p.gold+=20; // extra for using a code (base 20 + 20 = 40 total for referred player)
    }
    state.players.push(p); pushLog(`${name} 加入了戰鬥！分享碼 ${shareCode}`); save();
    return sendJson(res,{ok:true, id, name, shareCode, avatar:p.avatar, avatarUrl:p.avatarUrl, state:publicState()});
  }
  // v3: change your Muse avatar anytime (preset or your own image URL)
  if(req.method==='POST' && url.pathname==='/api/monster/avatar'){
    const body=await readBody(req);
    const p=state.players.find(x=>x.id===body.playerId);
    if(!p) return sendJson(res,{ok:false, error:'player not found'},400);
    const av = resolveAvatar(body.avatar, body.avatarUrl);
    p.avatar = av.avatar; p.avatarUrl = av.avatarUrl; pushLog(`${p.name} 換了 Muse 造型：${av.avatar === 'custom' ? '自訂頭像' : av.avatar === 'golden' ? 'Golden Jolly' : 'Jolly'}`); save();
    return sendJson(res,{ok:true, avatar:p.avatar, avatarUrl:p.avatarUrl, state:publicState()});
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
    if(state.gameOver) return sendJson(res,{ok:false, error:'game over — press 再玩一次 / New Game to start again', gameOver:true, state:publicState()},400);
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
      const killed = state.monster;
      const isFinal = state.monsterIndex >= MONSTERS.length - 1; // Red Dragon
      p.score+=20; for(const pl of state.players) pl.score+=10;
      for(const pl of state.players) pl.gold+=50;
      state.kills+=1;
      pushLog(`${killed.emoji} ${killed.name} 被打倒了！尾刀：${p.name} +20，全隊 +10，金幣 +50`);
      const settlement = { killed: killed.name, emoji: killed.emoji, image: killed.image, imageUrl: '/images/' + (killed.image || ''), killer: p.name, damage: totalDmg, lastHitBonus: 20, teamBonus: 10, goldBonus: 50, nextMonster: isFinal ? null : MONSTERS[state.monsterIndex + 1].name, victory: isFinal };
      state.lastSettlement = settlement;
      if(isFinal){
        // v3 ending: Red Dragon killed = full victory. No Abyss Demon, no endless loop.
        const top = [...state.players].sort((a,b)=>b.score-a.score)[0];
        setEnding('victory', '🏆 Jolly怪獸大冒險 — 勝利！', `紅龍被打倒了！${p.name} 完成尾刀，全隊通關。最高分：${top ? top.name + ' ' + top.score + ' 分' : '—'}，總擊殺 ${state.kills}。`);
        save();
        return sendJson(res,{ok:true, ...result, monsterKilled:true, killer:p.name, settlement, victory:true, state:publicState()});
      }
      spawnNextMonster(); save();
      return sendJson(res,{ok:true, ...result, monsterKilled:true, killer:p.name, settlement, state:publicState()});
    }
    // v3 ending: defeat when every player is down (no one left to fight or revive the team).
    if(state.players.length && state.players.every(pl => pl.hp <= 0)){
      setEnding('defeat', '💀 全隊倒下了…', `${state.monster.emoji} ${state.monster.name} 還剩 ${state.monster.hp} HP，全隊 HP 歸零。按「再玩一次」從史萊姆王重新開始。`);
      save();
      return sendJson(res,{ok:true, ...result, defeat:true, state:publicState()});
    }
    // Fixed 27 Nov (Irwan feedback): 1 attack/skill = 1 counter only. Counter is already done inside the round loop above for attack/fast/skill — do NOT add a second counter here.
    save(); return sendJson(res,{ok:true, ...result, state:publicState()});
  }
  if((req.method==='POST' || req.method==='GET') && url.pathname==='/api/monster/new-game'){
    state=freshState(); pushLog('新遊戲開始！史萊姆王出現了！HP 70'); save(); return sendJson(res,{ok:true, state:publicState()});
  }
  return sendJson(res,{ok:false, error:'not found. Try GET /api/monster/state'},404);
});
server.listen(PORT,HOST,()=>{ console.log(`Jolly怪獸大冒險 monster server v3 on http://${HOST}:${PORT}`); console.log(`Monster: ${state.monster.emoji} ${state.monster.name} HP ${state.monster.hp} | players: ${state.players.length}`); });
