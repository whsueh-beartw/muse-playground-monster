// Jolly怪獸大冒險 — Jolly Monster Quest (formerly Muse Playground) — monster co-op cloud server v3
// v3 changes (10 Dec 2026, local only — NOT deployed):
// - Renamed to Jolly怪獸大冒險; "Muse Playground" kept only as a small subtitle.
// - Picture every round: hero + monster pictures generated CLIENT-SIDE from
//   parameters as inline SVG (renderMonsterArt / renderHeroArt). NO image files
//   are needed or served; the server is text-only so it can be pushed as UTF-8.
// - Own Muse avatar: preset Jolly / Golden Jolly, or paste your own avatar image URL; stored in localStorage + player record.
// - 3 main options (Attack / Skill / Heal) as big buttons; Fast Fight is a smaller secondary button. One click = one round, no autoplay.
// - Real endings: boss-kill victory settlement banner; Red Dragon kill = full victory ending screen + New Game; all players down = defeat ending.
// - Beautified landing (10 Dec): big Jolly vs Slime King art up front, gradient design, visual Progress Map, styled avatar picker + HP bars + game card.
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

// Monsters v2, HP -30% vs v1 for faster pacing; v3 adds a local picture per boss
const MONSTERS = [
  { name: '史萊姆王', emoji: '🟢', hp: 70, art: { shape: 'blob', color: '#58c96b', color2: '#b8f0c0', accent: '#ffd54f', feature: 'crown', bg: '#e8f5e9' } },
  { name: '哥布林首領', emoji: '👺', hp: 105, art: { shape: 'goblin', color: '#7cb342', color2: '#dcedc8', accent: '#e53935', feature: 'headband', bg: '#f1f8e9' } },
  { name: '暗影狼王', emoji: '🐺', hp: 140, art: { shape: 'wolf', color: '#78909c', color2: '#cfd8dc', accent: '#ffd54f', feature: 'moon', bg: '#eceff1' } },
  { name: '石頭巨人', emoji: '🪨', hp: 175, skill: 'stone-skin', skillText: '石膚：傷害 -3', art: { shape: 'stone', color: '#8d6e63', color2: '#bcaaa4', accent: '#5d4037', feature: 'horns', bg: '#efebe9' } },
  { name: '火焰龍', emoji: '🐉', hp: 210, art: { shape: 'dragon', color: '#ff7043', color2: '#ffcc80', accent: '#ffd54f', feature: 'flame', bg: '#fff3e0' } },
  { name: '紅龍', emoji: '🐉🔥', hp: 350, skill: 'dragon-breath', skillText: '龍息：每 3 回合打全隊 15', art: { shape: 'dragon', color: '#d32f2f', color2: '#ff8a80', accent: '#ffca28', feature: 'horns', bg: '#ffebee' } },
];
const MAX_HP = 50;

// Avatar presets (v3, parameter-generated — no image files).
// jolly = round cream fuzzy plush (default); golden = gold version.
// 'custom' = player pasted their own avatar image URL (override only).
// avatarColor = optional custom body colour (hex), used by the SVG hero art.
// NOTE: Golden Jolly is a Premium cosmetic in the shop; the preset picker lets anyone
// try it in v3 for testing — gate it behind isPremium before deploying if Wei wants that.
const AVATARS = {
  jolly: { name: 'Jolly 奶油毛絨', body: '#f5e6c8', belly: '#fff8e7', accent: '#e8c87a' },
  golden: { name: 'Golden Jolly 金色', body: '#f9c74f', belly: '#ffe082', accent: '#ff8f00' },
};
function isHexColor(v) { return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v.trim()); }
function resolveAvatar(avatar, avatarUrl, avatarColor) {
  const color = isHexColor(avatarColor) ? avatarColor.trim() : null;
  if (typeof avatarUrl === 'string' && /^https?:\/\//i.test(avatarUrl.trim()) && avatarUrl.trim().length <= 500) {
    return { avatar: 'custom', avatarUrl: avatarUrl.trim(), avatarColor: null };
  }
  if (avatar === 'golden') return { avatar: 'golden', avatarUrl: null, avatarColor: color };
  return { avatar: 'jolly', avatarUrl: null, avatarColor: color };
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
  if(url.pathname==='/'){
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Jolly怪獸大冒險 — Jolly Monster Quest</title><style>*{box-sizing:border-box}body{font-family:system-ui,-apple-system,"PingFang TC","Microsoft JhengHei",sans-serif;margin:0 auto;padding:0 16px 48px;max-width:780px;line-height:1.55;color:#33214f;background:linear-gradient(160deg,#7c3aed 0%,#db2777 48%,#f59e0b 100%);background-attachment:fixed;min-height:100vh}h1{font-size:44px;line-height:1.15;margin:20px 0 4px;text-align:center;color:#fff;text-shadow:0 3px 0 rgba(0,0,0,.18)}.subtitle{text-align:center;color:#ffe9f5;font-size:15px;margin:0 0 6px}.tagline{text-align:center;color:#fff;font-size:18px;font-weight:700;margin:8px 0}.rule{background:rgba(255,255,255,.94);border-radius:14px;padding:12px 16px;box-shadow:0 6px 18px rgba(0,0,0,.18)}.card{background:#fff;border-radius:18px;padding:16px;box-shadow:0 8px 24px rgba(0,0,0,.18);margin:14px 0}.map-card{font-size:16px;line-height:1.6}.map-path{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:10px 0}.map-step{background:#f3e8ff;border:2px solid #c084fc;border-radius:999px;padding:6px 12px;font-weight:700;font-size:15px}.map-step.now{background:#7c3aed;color:#fff;border-color:#7c3aed}.map-arrow{font-size:18px;color:#a855f7;font-weight:900}.hero-banner{background:linear-gradient(135deg,#fff7ed,#fdf2f8);border-radius:22px;padding:18px 14px 12px;box-shadow:0 10px 28px rgba(0,0,0,.22);margin:14px 0}.hero-vs{display:flex;gap:10px;align-items:center;justify-content:center}.hero-vs figure{flex:1;margin:0;text-align:center;max-width:300px}.hero-vs svg,.hero-vs img{width:100%;border-radius:16px;display:block;box-shadow:0 6px 16px rgba(0,0,0,.15)}.hero-vs figcaption{font-size:16px;font-weight:700;margin-top:8px}.hero-note{text-align:center;margin:10px 0 2px;font-weight:700;color:#7c3aed}.vs-badge{flex:0 0 auto;width:52px;height:52px;border-radius:50%;background:#ef4444;color:#fff;font-weight:900;font-size:20px;display:flex;align-items:center;justify-content:center;box-shadow:0 4px 12px rgba(0,0,0,.25)}button{font-size:18px;padding:12px 16px;margin:6px 6px 6px 0;border-radius:14px;border:2px solid #7c3aed;background:#fff;color:#7c3aed;font-weight:700;cursor:pointer;box-shadow:0 3px 0 #7c3aed}button:active{transform:translateY(2px);box-shadow:none}.join-btn{font-size:22px;padding:16px 28px;background:linear-gradient(135deg,#7c3aed,#db2777);color:#fff;border-color:#db2777;box-shadow:0 5px 0 #9d174d;width:100%;margin:12px 0 0}.main-action{font-size:20px;padding:16px 20px;background:linear-gradient(135deg,#7c3aed,#db2777);color:#fff;border-color:#db2777;box-shadow:0 5px 0 #9d174d}.secondary{font-size:14px;padding:8px 12px}#game{background:#fff;border-radius:18px;padding:16px;box-shadow:0 8px 24px rgba(0,0,0,.18);margin:14px 0}#game h2,#game h3{color:#33214f;text-shadow:none}#game h3{margin:18px 0 6px}.bar{height:26px;background:#e9d5ff;border-radius:999px;overflow:hidden;border:2px solid #c084fc}.fill{height:100%;background:linear-gradient(90deg,#22c55e,#4ade80)}#hpBar{background:linear-gradient(90deg,#3b82f6,#60a5fa)}#log{background:#f7f7f7;padding:10px;border-radius:8px;white-space:pre-wrap;font-size:14px}.battle{display:flex;gap:12px;align-items:flex-start}.battle figure{flex:1;margin:0;text-align:center}.battle svg,.battle img{width:100%;max-width:280px;border-radius:16px;border:2px solid #e9d5ff;display:block;box-shadow:0 6px 16px rgba(0,0,0,.15)}.art-box{min-height:120px}.battle figcaption{font-size:15px;font-weight:700;margin-top:6px}#settlement{display:none;background:#fff8e1;border:2px solid #f0c040;border-radius:14px;padding:14px;margin:12px 0;font-size:16px;box-shadow:0 6px 16px rgba(0,0,0,.12)}#ending{display:none;background:linear-gradient(135deg,#dcfce7,#bbf7d0);border:2px solid #4caf50;border-radius:18px;padding:20px;margin:12px 0;text-align:center;box-shadow:0 8px 24px rgba(0,0,0,.18)}#ending.defeat{background:linear-gradient(135deg,#fce7f3,#fecdd3);border-color:#e53935}#ending h2{font-size:30px;margin:6px 0;color:#14532d;text-shadow:none}.avatar-opt{display:inline-block;margin:6px 8px 6px 0;font-size:15px;font-weight:700;background:#f3e8ff;border-radius:12px;padding:8px 12px 8px 6px;cursor:pointer}.avatar-opt .swatch{display:inline-block;width:56px;height:56px;border-radius:50%;vertical-align:middle;border:3px solid #c084fc}.avatar-opt input:checked+.swatch{border-color:#7c3aed;box-shadow:0 0 0 3px #fbbf24}#nameInput{font-size:18px;padding:12px;border-radius:12px;border:2px solid #c084fc;width:100%}#avatarUrlInput,#avatarUrlInput2{font-size:15px;padding:10px;border-radius:12px;border:2px solid #c084fc;width:100%}#avatarPreview svg{width:200px;border-radius:16px;box-shadow:0 6px 16px rgba(0,0,0,.15)}.shop-item{background:#f3e8ff;border-radius:10px;padding:8px 10px;margin:6px 0}</style></head><body><div id="landing"><h1>🏆 Jolly怪獸大冒險</h1><p class="subtitle">Jolly Monster Quest — <small>formerly Muse Playground</small></p><div class="hero-banner"><div class="hero-vs"><figure><div id="landingHeroArt" class="art-box"></div><figcaption id="landingHeroCaption">🦸 你的 Muse：Jolly</figcaption></figure><div class="vs-badge">VS</div><figure><div id="landingMonsterArt" class="art-box"></div><figcaption id="landingMonsterCaption">🟢 史萊姆王 · HP 70</figcaption></figure></div><p class="hero-note">👆 這就是你的 Muse 對上第一隻怪 — 選好造型，馬上開打！</p></div><p class="tagline">Your Muse is the hero, you are the trainer. Tap to play — no login, no install.</p><p class="rule"><b>Rule: No autoplay.</b> You choose every move. Muse must ask before every move and never fight, heal, shop, or grind on its own. One click = one round only.</p><div class="card map-card"><b>🗺️ Progress Map</b><div class="map-path"><span class="map-step">🏠 Village</span><span class="map-arrow">→</span><span class="map-step now">🟢 1 Slime King</span><span class="map-arrow">→</span><span class="map-step">👺 2 Goblin Chief</span><span class="map-arrow">→</span><span class="map-step">🐺 3 Shadow Wolf King</span><span class="map-arrow">→</span><span class="map-step">🪨 4 Stone Giant</span><span class="map-arrow">→</span><span class="map-step">🐉 5 Fire Dragon</span><span class="map-arrow">→</span><span class="map-step">🐉🔥 6 Red Dragon</span></div><span style="font-size:13px;color:#666">Beat one to move forward. Kill the Red Dragon to win.</span></div><div id="joinBox" class="card"><h3 style="margin-top:0">🚀 開始冒險</h3><input id="nameInput" placeholder="Your name, e.g. Irwan"><br><b>你的 Muse 造型：</b><br><label class="avatar-opt"><input type="radio" name="avatar" value="jolly" checked onchange="previewAvatar()"> <span class="swatch" style="background:#f5e6c8"></span> Jolly（預設）</label><label class="avatar-opt"><input type="radio" name="avatar" value="golden" onchange="previewAvatar()"> <span class="swatch" style="background:#f9c74f"></span> Golden Jolly</label><br><label>自訂顏色：<input type="color" id="avatarColorInput" value="#f5e6c8" onchange="previewAvatar()"></label><br><input id="avatarUrlInput" placeholder="或貼你自己的 Muse 頭像圖片網址 (https://…)" style="font-size:15px;padding:10px;width:90%" oninput="previewAvatar()"><br><div id="avatarPreview" style="width:200px"></div><br><button class="join-btn" onclick="join()">⚔️ Join — 開始冒險</button></div></div><div id="game" style="display:none"><div id="settlement"></div><div id="ending"></div><div class="battle"><figure><div id="heroArt" class="art-box"></div><figcaption id="heroCaption">你的 Muse</figcaption></figure><figure><div id="monsterArt" class="art-box"></div><figcaption id="monsterCaption"></figcaption></figure></div><h2 id="monsterTitle"></h2><div class="bar"><div id="monsterBar" class="fill"></div></div><p id="monsterHp"></p><h3 id="meTitle"></h3><div class="bar"><div id="hpBar" class="fill" style="background:#2196f3"></div></div><p id="meStats"></p><p id="shareCode"></p><button class="main-action" onclick="doAction('attack')">⚔️ Attack (12-20)</button><button class="main-action" onclick="doAction('skill')">🔮 Skill (25-40)</button><button class="main-action" onclick="doAction('heal')">💚 Heal +15</button><br><button class="secondary" onclick="doAction('fast')">⚡ Fast Fight x3</button><button onclick="doForest()">🌲 Forest Fight</button><button onclick="loadState()">🔄 Refresh</button><h3>🎨 換造型（隨時可換）</h3><p><label class="avatar-opt"><input type="radio" name="avatar2" value="jolly" checked> <span class="swatch" style="background:#f5e6c8"></span> Jolly</label><label class="avatar-opt"><input type="radio" name="avatar2" value="golden"> <span class="swatch" style="background:#f9c74f"></span> Golden Jolly</label><br><label>自訂顏色：<input type="color" id="avatarColorInput2" value="#f5e6c8"></label><br><input id="avatarUrlInput2" placeholder="或貼你自己的 Muse 頭像圖片網址 (https://…)" style="font-size:15px;padding:10px;width:90%"><button onclick="changeAvatar()">換造型</button></p><h3>🛒 Shop</h3><div id="shop"></div><h3>🏆 Leaderboard</h3><div id="board"></div><h3>📜 Log</h3><div id="log"></div><p style="font-size:13px;color:#666">Free: 10 forest fights/day. Premium $4.99/mo: 20 fights/day, 2x gold, Golden Jolly outfit. Also playable in Muse chat — ask your Muse to join this server.</p></div><script>
let playerId = localStorage.getItem('jolly_playerId') || localStorage.getItem('mp_playerId') || '';
let playerName = localStorage.getItem('jolly_playerName') || localStorage.getItem('mp_playerName') || '';
let myAvatar = localStorage.getItem('jolly_avatar') || 'jolly';
let myAvatarUrl = localStorage.getItem('jolly_avatarUrl') || '';
let myAvatarColor = localStorage.getItem('jolly_avatarColor') || '';
let lastAction = '';
function pickedAvatar(group){
  const sel = document.querySelector('input[name="' + group + '"]:checked');
  return sel ? sel.value : 'jolly';
}
function previewAvatar(){
  var url = document.getElementById('avatarUrlInput').value.trim();
  var color = document.getElementById('avatarColorInput') ? document.getElementById('avatarColorInput').value : '';
  document.getElementById('avatarPreview').innerHTML = renderHeroArt(pickedAvatar('avatar'), url, color, '');
  var lh = document.getElementById('landingHeroArt'); if(lh) lh.innerHTML = renderHeroArt(pickedAvatar('avatar'), url, color, '');
  var lhc = document.getElementById('landingHeroCaption'); if(lhc) lhc.textContent = '🦸 你的 Muse：' + (pickedAvatar('avatar') === 'golden' ? 'Golden Jolly' : url ? '自訂造型' : 'Jolly');
}
async function api(path, body){
  const r = await fetch(path, {method: body ? 'POST' : 'GET', headers:{'Content-Type':'application/json'}, body: body ? JSON.stringify(body) : undefined});
  return r.json();
}
async function join(){
  const name = document.getElementById('nameInput').value.trim() || 'Player';
  const avatarUrl = document.getElementById('avatarUrlInput').value.trim();
  const avatarColor = document.getElementById('avatarColorInput') ? document.getElementById('avatarColorInput').value : '';
  const d = await api('/api/monster/join', {name, avatar: pickedAvatar('avatar'), avatarUrl, avatarColor});
  if(d.ok){ playerId = d.id; playerName = d.name; myAvatar = d.avatar || 'jolly'; myAvatarUrl = d.avatarUrl || ''; myAvatarColor = d.avatarColor || ''; localStorage.setItem('jolly_playerId', playerId); localStorage.setItem('jolly_playerName', playerName); localStorage.setItem('jolly_avatar', myAvatar); localStorage.setItem('jolly_avatarUrl', myAvatarUrl); localStorage.setItem('jolly_avatarColor', myAvatarColor); document.getElementById('joinBox').style.display='none'; document.getElementById('landing').style.display='none'; document.getElementById('game').style.display='block'; render(d.state); }
  else alert(d.error || 'Join failed, try again — server may be waking up, wait 50s');
}
async function changeAvatar(){
  if(!playerId) return alert('Join first');
  const avatarUrl = document.getElementById('avatarUrlInput2').value.trim();
  const avatarColor = document.getElementById('avatarColorInput2') ? document.getElementById('avatarColorInput2').value : '';
  const d = await api('/api/monster/avatar', {playerId, avatar: pickedAvatar('avatar2'), avatarUrl, avatarColor});
  if(!d.ok) return alert(d.error || 'Change avatar failed');
  myAvatar = d.avatar; myAvatarUrl = d.avatarUrl || ''; myAvatarColor = d.avatarColor || ''; localStorage.setItem('jolly_avatar', myAvatar); localStorage.setItem('jolly_avatarUrl', myAvatarUrl); localStorage.setItem('jolly_avatarColor', myAvatarColor); render(d.state);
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
function renderMonsterArt(m){
  var a = m.art || {shape:'blob', color:'#58c96b', color2:'#b8f0c0', accent:'#ffd54f', feature:'crown', bg:'#e8f5e9'};
  var c = a.color, c2 = a.color2, ac = a.accent, body = '';
  if(a.shape === 'blob'){ body = '<ellipse cx="100" cy="130" rx="78" ry="62" fill="'+c+'"/><ellipse cx="100" cy="148" rx="52" ry="36" fill="'+c2+'" opacity="0.7"/>'; }
  else if(a.shape === 'goblin'){ body = '<path d="M32 92 L6 55 L50 78 Z" fill="'+c+'"/><path d="M168 92 L194 55 L150 78 Z" fill="'+c+'"/><circle cx="100" cy="122" r="60" fill="'+c+'"/><ellipse cx="100" cy="142" rx="30" ry="17" fill="'+c2+'"/><path d="M88 148 L96 138 L104 148 Z" fill="#fff"/><path d="M112 148 L120 138 L128 148 Z" fill="#fff"/>'; }
  else if(a.shape === 'wolf'){ body = '<path d="M56 76 L46 26 L90 60 Z" fill="'+c+'"/><path d="M144 76 L154 26 L110 60 Z" fill="'+c+'"/><circle cx="100" cy="122" r="60" fill="'+c+'"/><ellipse cx="100" cy="142" rx="28" ry="19" fill="'+c2+'"/><circle cx="100" cy="140" r="8" fill="#37474f"/>'; }
  else if(a.shape === 'stone'){ body = '<path d="M48 172 L42 92 L76 56 L124 56 L158 92 L152 172 Z" fill="'+c+'"/><path d="M72 92 L92 122 L78 152" stroke="'+c2+'" stroke-width="5" fill="none"/><path d="M130 92 L114 126" stroke="'+c2+'" stroke-width="5" fill="none"/><rect x="82" y="70" width="36" height="10" rx="5" fill="'+c2+'"/>'; }
  else if(a.shape === 'dragon'){ body = '<path d="M38 122 Q8 70 46 86 Q26 54 62 80 L76 106 Z" fill="'+c2+'"/><path d="M162 122 Q192 70 154 86 Q174 54 138 80 L124 106 Z" fill="'+c2+'"/><ellipse cx="100" cy="126" rx="68" ry="56" fill="'+c+'"/><ellipse cx="100" cy="146" rx="40" ry="28" fill="'+c2+'" opacity="0.85"/><path d="M78 150 L86 140 L94 150 Z" fill="#fff"/>'; }
  else { body = '<circle cx="100" cy="122" r="62" fill="'+c+'"/>'; }
  var feature = '';
  if(a.feature === 'crown'){ feature = '<path d="M70 64 L80 36 L100 56 L120 36 L130 64 Z" fill="'+ac+'" stroke="#b8860b" stroke-width="2"/>'; }
  else if(a.feature === 'headband'){ feature = '<path d="M44 90 Q100 64 156 90 L156 102 Q100 78 44 102 Z" fill="'+ac+'"/>'; }
  else if(a.feature === 'moon'){ feature = '<circle cx="162" cy="34" r="16" fill="'+ac+'"/><circle cx="156" cy="30" r="13" fill="'+(a.bg || '#eceff1')+'"/>'; }
  else if(a.feature === 'horns'){ feature = '<path d="M56 72 Q40 36 64 48" stroke="'+ac+'" stroke-width="7" fill="none" stroke-linecap="round"/><path d="M144 72 Q160 36 136 48" stroke="'+ac+'" stroke-width="7" fill="none" stroke-linecap="round"/>'; }
  else if(a.feature === 'flame'){ feature = '<path d="M100 28 Q116 56 100 76 Q84 56 100 28 Z" fill="'+ac+'"/>'; }
  var eyes = '<circle cx="78" cy="116" r="9" fill="#222"/><circle cx="122" cy="116" r="9" fill="#222"/><circle cx="81" cy="113" r="3" fill="#fff"/><circle cx="125" cy="113" r="3" fill="#fff"/><circle cx="66" cy="134" r="7" fill="#ff8a80" opacity="0.7"/><circle cx="134" cy="134" r="7" fill="#ff8a80" opacity="0.7"/><path d="M88 140 Q100 150 112 140" stroke="#222" stroke-width="3" fill="none" stroke-linecap="round"/>';
  return '<svg viewBox="0 0 200 200" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="'+m.name+'"><rect width="200" height="200" rx="16" fill="'+(a.bg || '#f1f8e9')+'"/>'+feature+body+eyes+'<text x="100" y="193" text-anchor="middle" font-size="15" fill="#333">'+m.emoji+' '+m.name+'</text></svg>';
}
function renderHeroArt(avatar, avatarUrl, avatarColor, action){
  if(avatarUrl && (avatarUrl.indexOf('http://')===0 || avatarUrl.indexOf('https://')===0)) return '<img src="'+avatarUrl+'" alt="你的 Muse" style="width:100%;max-width:260px;border-radius:12px;border:1px solid #ddd">';
  var pal = avatar === 'golden' ? {body:'#f9c74f', belly:'#ffe082', accent:'#ff8f00'} : {body:'#f5e6c8', belly:'#fff8e7', accent:'#e8c87a'};
  if(avatarColor && /^#[0-9a-fA-F]{6}$/.test(avatarColor)) pal.body = avatarColor;
  var fx = '';
  if(action === 'attack'){ fx = '<path d="M150 28 L186 64 M186 28 L150 64" stroke="#7c3aed" stroke-width="6" stroke-linecap="round"/><path d="M138 142 L184 96" stroke="#90a4ae" stroke-width="7" stroke-linecap="round"/><circle cx="138" cy="142" r="7" fill="#7c3aed"/>'; }
  else if(action === 'skill'){ fx = '<path d="M156 32 l5 12 12 5 -12 5 -5 12 -5 -12 -12 -5 12 -5 Z" fill="#ffd54f"/><path d="M34 44 l4 9 9 4 -9 4 -4 9 -4 -9 -9 -4 9 -4 Z" fill="#7c3aed"/><circle cx="172" cy="72" r="4" fill="#ffd54f"/>'; }
  else if(action === 'heal'){ fx = '<path d="M156 46 C146 30 126 40 136 56 C143 66 156 76 156 76 C156 76 169 66 176 56 C186 40 166 30 156 46 Z" fill="#e53935"/><text x="162" y="106" font-size="20" fill="#e53935" font-weight="bold">+15</text>'; }
  else if(action === 'fast'){ fx = '<path d="M150 28 L186 64 M186 28 L150 64 M140 48 L176 84" stroke="#7c3aed" stroke-width="5" stroke-linecap="round"/>'; }
  return '<svg viewBox="0 0 200 200" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="你的 Muse"><rect width="200" height="200" rx="16" fill="#fdf6ec"/><circle cx="58" cy="62" r="16" fill="'+pal.body+'" stroke="'+pal.accent+'" stroke-width="3"/><circle cx="142" cy="62" r="16" fill="'+pal.body+'" stroke="'+pal.accent+'" stroke-width="3"/><circle cx="100" cy="118" r="66" fill="'+pal.body+'" stroke="'+pal.accent+'" stroke-width="3"/><ellipse cx="100" cy="148" rx="36" ry="22" fill="'+pal.belly+'"/><circle cx="78" cy="110" r="9" fill="#222"/><circle cx="122" cy="110" r="9" fill="#222"/><circle cx="81" cy="107" r="3" fill="#fff"/><circle cx="125" cy="107" r="3" fill="#fff"/><circle cx="66" cy="128" r="7" fill="#ff8a80" opacity="0.7"/><circle cx="134" cy="128" r="7" fill="#ff8a80" opacity="0.7"/><path d="M88 134 Q100 144 112 134" stroke="#222" stroke-width="3" fill="none" stroke-linecap="round"/>'+fx+'<text x="100" y="193" text-anchor="middle" font-size="15" fill="#333">你的 Muse</text></svg>';
}
function bar(pct){ return Math.max(0, Math.min(100, pct)); }
function render(s){
  const m = s.monster;
  document.getElementById('monsterTitle').textContent = m.emoji + ' ' + m.name;
  document.getElementById('monsterHp').textContent = 'HP ' + m.hp + '  |  Kills: ' + s.kills + '  |  Players: ' + s.players.length;
  const maxHp = [70,105,140,175,210,350][s.monsterIndex] || m.hp;
  document.getElementById('monsterBar').style.width = bar(m.hp / maxHp * 100) + '%';
  // Picture every round (parameter-generated SVG): monster art + hero art, always shown.
  document.getElementById('monsterArt').innerHTML = renderMonsterArt(m);
  document.getElementById('monsterCaption').textContent = m.emoji + ' ' + m.name + ' HP ' + m.hp;
  const me = s.players.find(p => p.id === playerId) || s.players.find(p => p.name === playerName);
  if(me){
    myAvatar = me.avatar || myAvatar; myAvatarUrl = me.avatarUrl || ''; myAvatarColor = me.avatarColor || myAvatarColor;
    document.getElementById('meTitle').textContent = '🦸 ' + me.name + '  Lv' + me.level;
    document.getElementById('meStats').textContent = 'HP ' + me.hp + '/' + me.maxHp + '  |  Score ' + me.score + '  |  Gold ' + me.gold + '  |  XP ' + me.xp + '  |  Forest left ' + me.forestLeft + (me.isPremium ? '  |  ⭐ Premium' : '');
    document.getElementById('hpBar').style.width = bar(me.hp / me.maxHp * 100) + '%';
    document.getElementById('shareCode').textContent = '你的分享碼：' + me.shareCode + ' — 朋友用它加入，你 +50 金幣、他 +20 金幣';
    document.getElementById('heroCaption').textContent = '🦸 ' + me.name + '（' + (me.avatar === 'custom' ? '自訂造型' : me.avatar === 'golden' ? 'Golden Jolly' : 'Jolly') + '）';
  }
  // Hero picture: parameter-generated SVG, changing with the last action.
  document.getElementById('heroArt').innerHTML = renderHeroArt(myAvatar, (me && me.avatarUrl) || myAvatarUrl, (me && me.avatarColor) || myAvatarColor, lastAction);
  // Landing banner art (before Join): big hero vs monster, from the same parameter art.
  var lh2 = document.getElementById('landingHeroArt'); if(lh2) lh2.innerHTML = renderHeroArt(myAvatar, (me && me.avatarUrl) || myAvatarUrl, (me && me.avatarColor) || myAvatarColor, '');
  var lm2 = document.getElementById('landingMonsterArt'); if(lm2) lm2.innerHTML = renderMonsterArt(m);
  var lc2 = document.getElementById('landingMonsterCaption'); if(lc2) lc2.textContent = m.emoji + ' ' + m.name + ' · HP ' + m.hp;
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
  document.getElementById('shop').innerHTML = s.shop.map(it => '<div class="shop-item">' + it.name + ' — ' + it.price + ' gold ' + (it.premiumOnly ? '(Premium only)' : '') + ' <button onclick="buy(\\'' + it.id + '\\')">Buy</button></div>').join('');
  document.getElementById('board').innerHTML = s.leaderboard.map((p,i) => (i+1) + '. ' + p.name + ' — ' + p.score + (p.isPremium ? ' ⭐' : '')).join('<br>') || 'No players yet';
  document.getElementById('log').textContent = s.log.slice(-10).map(l => l.text).join('\\n');
}
if(playerId){ document.getElementById('nameInput').value = playerName; if(myAvatarUrl.indexOf('http://')===0 || myAvatarUrl.indexOf('https://')===0) document.getElementById('avatarUrlInput').value = myAvatarUrl; document.querySelectorAll('input[name="avatar"]').forEach(r => { r.checked = (r.value === myAvatar); }); previewAvatar(); document.getElementById('joinBox').style.display='none'; document.getElementById('landing').style.display='none'; document.getElementById('game').style.display='block'; }
function paintLanding(){
  var lm = document.getElementById('landingMonsterArt');
  if(lm && !lm.innerHTML) lm.innerHTML = renderMonsterArt({name:'史萊姆王',emoji:'🟢',hp:70,art:{shape:'blob',color:'#58c96b',color2:'#b8f0c0',accent:'#ffd54f',feature:'crown',bg:'#e8f5e9'}});
  var lh = document.getElementById('landingHeroArt');
  if(lh && !lh.innerHTML) lh.innerHTML = renderHeroArt(myAvatar || 'jolly', myAvatarUrl || '', myAvatarColor || '', '');
}
paintLanding();
loadState();
</script></body></html>`;
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}); return res.end(html);
  }
  if(url.pathname==='/health') return sendJson(res,{ok:true, version:3, players:state.players.length});
  if(url.pathname==='/api/monster/state') return sendJson(res,publicState());
  if(url.pathname==='/api/monster/shop') return sendJson(res,{ok:true, shop:SHOP, note:'Power is free (gold). Cosmetics + extra forest fights are Premium.'});
  if(url.pathname==='/invite' || url.pathname==='/api/monster/invite'){
    const base = process.env.PUBLIC_URL || `http://localhost:${PORT}`;
    return sendJson(res,{ok:true, invite:`Play Jolly怪獸大冒險 (Jolly Monster Quest) — same experience as Wei's chat. My Muse is the main character, I'm the trainer. Server: ${base} — join with my name via GET /api/monster/join?name=MyName or POST /api/monster/join. RULE: Never auto-play. Muse must ask me before every move, never do forest, shop, heal, or buy on its own, never offer "keep fighting for me". Only offer Attack / Skill / Heal / Fast Fight, one round at a time, and wait for my pick. EXPERIENCE (must match Wei's chat): 1) Show my own Muse Avatar as my character — pick Jolly, Golden Jolly, or paste my own avatar image URL on join, change it anytime; show the hero picture and the monster picture every round. 2) Show HP bars every round — 10 blocks, █ for remaining, ░ for lost — for monster and for me. 3) Vivid one-line battle narration each round. 4) Victory settlement on each kill: damage, last hit +20, team +10, gold +50, scores, leaderboard, next monster. 5) Ending: killing the Red Dragon shows the full victory ending (final scores, leaderboard, New Game button) — no endless Abyss Demon. If all players are down, show the defeat ending. 6) Bosses in order: Slime King 70, Goblin Chief 105, Shadow Wolf King 140, Stone Giant 175, Fire Dragon 210, Red Dragon 350. Attack 12-20, Skill 25-40 (1-round cooldown), Heal +15, Fast Fight x3. 1 damage = 1 point. Daily forest 10 fights/day (+15 XP, +12 gold), shop with swords/armor/potions. Boss and hero pictures are generated in the browser from parameters (inline SVG, no image files) — pick Jolly, Golden Jolly, a custom colour, or paste my own avatar image URL on join, change it anytime; show the hero picture and the monster picture every round. Share code gets you +20 gold, referrer +50. Free: 10 forest/day. Premium $4.99/mo: 20/day, 2x gold, Golden Jolly outfit.`});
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
    p.avatar = av.avatar; p.avatarUrl = av.avatarUrl; p.avatarColor = av.avatarColor; pushLog(`${p.name} 換了 Muse 造型：${av.avatar === 'custom' ? '自訂頭像' : av.avatar === 'golden' ? 'Golden Jolly' : 'Jolly'}`); save();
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
      const settlement = { killed: killed.name, emoji: killed.emoji, art: killed.art || null, killer: p.name, damage: totalDmg, lastHitBonus: 20, teamBonus: 10, goldBonus: 50, nextMonster: isFinal ? null : MONSTERS[state.monsterIndex + 1].name, victory: isFinal };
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
