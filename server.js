const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const USERS_FILE = path.join(__dirname, 'users.json');
function loadUsers(){ try { return JSON.parse(fs.readFileSync(USERS_FILE)); } catch(e){ return {}; } }
function saveUsers(u){ fs.writeFileSync(USERS_FILE, JSON.stringify(u,null,2)); }
function hashPass(user, pass){ return crypto.createHash('sha256').update('salt_v1_'+user+pass).digest('hex'); }

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static('public'));
app.use(express.json());

app.post('/api/signup', (req,res)=>{
  const { username, password } = req.body;
  if(!username || !password) return res.status(400).json({ error:'missing' });
  const users = loadUsers();
  if(users[username]) return res.status(400).json({ error:'exists' });
  users[username] = { passwordHash: hashPass(username,password), wins:0, losses:0, crowns:0 };
  saveUsers(users);
  return res.json({ ok:true });
});
app.post('/api/signin', (req,res)=>{
  const { username, password } = req.body;
  const users = loadUsers();
  const u = users[username];
  if(!u) return res.status(400).json({ error:'no_user' });
  if(u.passwordHash !== hashPass(username,password)) return res.status(400).json({ error:'bad_pass' });
  return res.json({ ok:true, user:{ username, wins:u.wins, losses:u.losses, crowns:u.crowns } });
});

let rooms = {}; // roomId -> room
let waiting = []; // sockets waiting for match

const TICK = 100;
const ELIXIR_PER_TICK = 0.1;
const MAX_JIZ = 9;

const CARD_POOL = [
  { name:'Peka', type:'melee', cost:4, hp:160, dmg:22, speed:0.6, sprite:'Peka.png', w:32, h:48 },
  { name:'Archer', type:'ranged', cost:2, hp:40, dmg:6, speed:1.6, sprite:'Archer.png', w:32, h:48 },
  { name:'Cannon', type:'building', cost:3, hp:120, dmg:12, speed:0.0, sprite:'Cannon.png', w:48, h:48 },
  { name:'Giant', type:'melee', cost:5, hp:220, dmg:20, speed:0.8, sprite:'', w:64, h:64 }
];

function createRoom(id){
  return {
    id, players:{}, entities:[], nextId:1, started:false, chat:[], jiz:{}, bots:false
  };
}

function spawnTower(room, side){
  const id = room.nextId++;
  const tower = { id, type:'tower', side, hp:200, x: side===0?60:300, y: 100, radius:28 };
  room.entities.push(tower);
}

function spawnTroop(room, ownerSocket, card, lane){
  const id = room.nextId++;
  const player = room.players[ownerSocket];
  const side = player.side;
  const dir = side===0 ? 1 : -1;
  const x = side===0 ? 100 : 260;
  const y = lane===0 ? 90 : 170;
  const troop = { id, type:'troop', owner:ownerSocket, name:card.name, hp:card.hp, maxhp:card.hp, dmg:card.dmg, speed:card.speed, x, y, dir, radius:12, sprite:card.sprite, w:card.w, h:card.h, attackCooldown:0 };
  room.entities.push(troop);
  return troop;
}

function initRoomIfNeeded(roomId){
  if(!rooms[roomId]){
    const r = createRoom(roomId);
    rooms[roomId]=r;
    spawnTower(r,0);
    spawnTower(r,1);
    r.jiz = {};
  }
  return rooms[roomId];
}

function roomTick(room){
  for(const sid in room.players){
    const p = room.players[sid];
    p.jiz = Math.min(MAX_JIZ, (p.jiz||0) + ELIXIR_PER_TICK);
  }
  for(const e of room.entities){
    if(e.type==='troop'){
      let target = null;
      let minD = 1e9;
      let ownerSide = (room.players[e.owner]||{}).side || 0;
      for(const o of room.entities){
        if(o.id===e.id) continue;
        let oSide = null;
        if(o.type==='tower') oSide = o.side;
        else if(o.type==='troop') {
          const owner = room.players[o.owner];
          if(owner) oSide = owner.side;
        }
        if(oSide===null || oSide===ownerSide) continue;
        const d = Math.hypot(o.x - e.x, o.y - e.y);
        if(d < minD){ minD=d; target=o; }
      }
      if(target && e.attackCooldown<=0){
        const dist = Math.hypot(target.x - e.x, target.y - e.y);
        if(dist < e.radius + (target.radius||20) + 6){
          target.hp -= e.dmg;
          e.attackCooldown = 6;
        } else {
          const dx = (target.x - e.x);
          const dy = (target.y - e.y);
          const len = Math.hypot(dx,dy) || 1;
          e.x += (dx/len) * e.speed * (TICK/1000) * 60;
          e.y += (dy/len) * e.speed * (TICK/1000) * 60;
        }
      } else {
        if(e.attackCooldown>0) e.attackCooldown--;
      }
    }
  }
  room.entities = room.entities.filter(e => !( (e.type==='troop' || e.type==='tower') && e.hp<=0 ));
  const towers = room.entities.filter(e=>e.type==='tower');
  if(towers.length<2){
    const winnerSide = towers[0]?towers[0].side:null;
    io.to(room.id).emit('gameOver',{ winnerSide });
    try{
      const users = loadUsers();
      for(const sid in room.players){
        const p = room.players[sid];
        if(!p || !p.username) continue;
        if(p.side===winnerSide) users[p.username].wins = (users[p.username].wins||0)+1;
        else users[p.username].losses = (users[p.username].losses||0)+1;
      }
      saveUsers(users);
    }catch(e){ console.error(e); }
    clearInterval(room.interval);
    delete rooms[room.id];
    return;
  }
  const snap = { entities: room.entities, players: Object.fromEntries(Object.entries(room.players).map(([s,p])=>[s,{side:p.side,username:p.username, jiz: Math.floor(p.jiz||0)}])), t: Date.now() };
  io.to(room.id).emit('state', snap);
}

io.on('connection', socket=>{
  console.log('conn', socket.id);
  socket.on('joinQueue', ({ username })=>{
    waiting.push({ socketId: socket.id, username });
    if(waiting.length>=2){
      const a = waiting.shift();
      const b = waiting.shift();
      const roomId = 'room_'+Date.now();
      const room = initRoomIfNeeded(roomId);
      room.players[a.socketId] = { id:a.socketId, side:0, username:a.username, jiz:0 };
      room.players[b.socketId] = { id:b.socketId, side:1, username:b.username, jiz:0 };
      io.sockets.sockets.get(a.socketId)?.join(roomId);
      io.sockets.sockets.get(b.socketId)?.join(roomId);
      io.to(a.socketId).emit('matchFound',{ roomId, side:0, deck: CARD_POOL });
      io.to(b.socketId).emit('matchFound',{ roomId, side:1, deck: CARD_POOL });
      room.started = true;
      room.interval = setInterval(()=>roomTick(room), TICK);
    } else {
      io.to(socket.id).emit('queueStatus',{ queued:true, pos: waiting.length });
    }
  });

  socket.on('playCard', ({ roomId, cardName, lane })=>{
    const room = rooms[roomId];
    if(!room) return;
    const player = room.players[socket.id];
    if(!player) return;
    const card = CARD_POOL.find(c=>c.name===cardName);
    if(!card) return;
    const troop = spawnTroop(room, socket.id, card, lane);
    io.to(roomId).emit('spawn',{ troop });
  });

  socket.on('lobbyChat', ({ text, username })=>{
    const m = { text, username, t: Date.now() };
    io.emit('lobbyChat', m);
  });

  socket.on('roomChat', ({ roomId, text, username })=>{
    io.to(roomId).emit('roomChat', { text, username, t: Date.now() });
  });

  socket.on('disconnect', ()=>{ waiting = waiting.filter(w=>w.socketId!==socket.id); for(const rid in rooms){ const r=rooms[rid]; if(r.players[socket.id]){ delete r.players[socket.id]; io.to(rid).emit('meta',{ players: Object.keys(r.players).length }); if(Object.keys(r.players).length===0){ clearInterval(r.interval); delete rooms[rid]; } } } });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, ()=>console.log('listening',PORT));
