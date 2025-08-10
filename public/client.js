// client.js - Phase1 demo
const socket = io();
let username = null;
let currentRoom = null;
let side = 0;
let deck = [];
let entities = [];
let myId = null;

const signinOverlay = document.getElementById('signinOverlay');
const usernameIn = document.getElementById('username');
const passwordIn = document.getElementById('password');
const signinBtn = document.getElementById('signin');
const signupBtn = document.getElementById('signup');
const signinMsg = document.getElementById('signinMsg');

signinBtn.onclick = async ()=>{
  const u = usernameIn.value.trim();
  const p = passwordIn.value;
  if(!u||!p){ signinMsg.innerText='enter creds'; return; }
  const r = await fetch('/api/signin',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:u,password:p})});
  const j = await r.json();
  if(j.ok){ username=u; signinOverlay.style.display='none'; initAfterSign(); } else { signinMsg.innerText='signin failed'; }
};
signupBtn.onclick = async ()=>{
  const u = usernameIn.value.trim();
  const p = passwordIn.value;
  if(!u||!p){ signinMsg.innerText='enter creds'; return; }
  const r = await fetch('/api/signup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:u,password:p})});
  const j = await r.json();
  if(j.ok){ signinMsg.innerText='signup ok, sign in'; } else { signinMsg.innerText='signup failed: '+(j.error||''); }
};

function initAfterSign(){
  document.getElementById('chatInput').addEventListener('keydown', (e)=>{ if(e.key==='Enter') sendChat(); });
  document.getElementById('chatInput').placeholder = 'Press Enter to send';
  document.querySelectorAll('.tabBtn').forEach(b=> b.onclick = ()=> { document.querySelectorAll('.tabContent').forEach(t=>t.style.display='none'); document.getElementById(b.dataset.tab).style.display='block'; });
  document.getElementById('chatInput').value = '';
  // join queue
  socket.emit('joinQueue', { username });
  // UI deck placeholder
  deck = ['Peka','Archer','Cannon','Giant'];
  renderHotbar();
}

function sendChat(){
  const t = document.getElementById('chatInput').value.trim();
  if(!t) return;
  socket.emit('lobbyChat',{ text:t, username });
  document.getElementById('chatInput').value='';
}

socket.on('lobbyChat', m=>{
  const box = document.getElementById('chatBox');
  const div = document.createElement('div');
  div.className='chatMsg';
  div.innerHTML = `<span class="chatUser">${m.username}</span> <span>${escapeHtml(m.text)}</span><span class="smalltime">${new Date(m.t).toLocaleTimeString()}</span>`;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
});

socket.on('matchFound', ({ roomId, side: s, deck: d })=>{
  currentRoom = roomId; side = s; // deck is full card defs sometimes
  document.getElementById('signinOverlay').style.display='none';
  // setup game state
  myId = socket.id;
  deck = d.map(cd=>cd.name).slice(0,4);
  renderHotbar();
  document.getElementById('jizCount').innerText = '0';
});

// room chat send
document.getElementById('chatInput').addEventListener('keydown', (e)=>{ if(e.key==='Enter'){ sendChat(); } });

function renderHotbar(){
  const hb = document.getElementById('hotbar');
  hb.innerHTML = '';
  deck.forEach(name=>{
    const btn = document.createElement('button');
    btn.className='cardbtn';
    btn.innerText = name;
    btn.onpointerdown = (ev)=> startDrag(ev, name);
    hb.appendChild(btn);
  });
}

// simple drag-drop implementation
let dragging = null;
let dragName = '';
const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');

function startDrag(ev, name){
  dragging = { x: ev.clientX, y: ev.clientY };
  dragName = name;
  window.addEventListener('pointermove', doDrag);
  window.addEventListener('pointerup', endDrag);
}

function doDrag(ev){
  if(!dragging) return;
  dragging.x = ev.clientX; dragging.y = ev.clientY;
  drawLastState();
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  ctx.font = '14px Arial';
  ctx.fillText(dragName, dragging.x - canvas.getBoundingClientRect().left, dragging.y - canvas.getBoundingClientRect().top);
}

function endDrag(ev){
  window.removeEventListener('pointermove', doDrag);
  window.removeEventListener('pointerup', endDrag);
  if(!dragging) return;
  const rect = canvas.getBoundingClientRect();
  const cx = ev.clientX - rect.left;
  const cy = ev.clientY - rect.top;
  let allowed = false;
  if(side===0 && cx < canvas.width/2) allowed = true;
  if(side===1 && cx > canvas.width/2) allowed = true;
  if(allowed && currentRoom){
    const lane = cy < canvas.height/2 ? 0 : 1;
    socket.emit('playCard', { roomId: currentRoom, cardName: dragName, lane });
  }
  dragging = null; dragName = '';
}

socket.on('state', snap=>{
  if(!snap) return;
  entities = snap.entities;
  const p = snap.players && snap.players[socket.id];
  if(p) document.getElementById('jizCount').innerText = p.jiz;
  drawLastState();
});

socket.on('spawn', ({ troop })=>{});

socket.on('roomChat', m=>{
  const box = document.getElementById('chatBox');
  const div = document.createElement('div');
  div.className='chatMsg';
  div.innerHTML = `<span class="chatUser">${m.username}</span> <span>${escapeHtml(m.text)}</span><span class="smalltime">${new Date(m.t).toLocaleTimeString()}</span>`;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
});

socket.on('gameOver', ({ winnerSide })=>{
  alert('Game over! winner side: '+winnerSide);
});

function drawLastState(){
  ctx.clearRect(0,0,canvas.width,canvas.height);
  ctx.fillStyle = '#6ea962';
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.fillStyle = 'rgba(0,0,0,0.06)';
  ctx.fillRect(0, canvas.height*0.25 - 20, canvas.width, 40);
  ctx.fillRect(0, canvas.height*0.6 - 20, canvas.width, 40);
  for(const e of entities){
    if(e.type==='tower'){
      ctx.fillStyle = e.side===0 ? '#0ea5a4' : '#ef4444';
      ctx.fillRect(e.x-20, e.y-20, 40, 40);
      drawHpBar(e);
    } else if(e.type==='troop'){
      if(e.sprite){
        const img = new Image();
        img.src = '/sprites/' + e.sprite;
        ctx.drawImage(img, e.x - (e.w||24)/2, e.y - (e.h||24)/2, e.w||24, e.h||24);
      } else {
        ctx.beginPath();
        ctx.fillStyle = '#fff';
        ctx.arc(e.x,e.y, e.radius,0,Math.PI*2);
        ctx.fill();
      }
      drawHpBar(e);
    }
  }
}

function drawHpBar(e){
  const w = 40;
  const x = e.x - w/2;
  const y = e.y - (e.h||24)/2 - 8;
  const pct = Math.max(0, e.hp / (e.maxhp||100));
  ctx.fillStyle = 'rgba(0,0,0,0.5)';
  ctx.fillRect(x-1,y-1,w+2,8+2);
  ctx.fillStyle = '#444';
  ctx.fillRect(x,y,w,8);
  ctx.fillStyle = '#0f0';
  ctx.fillRect(x,y, w*pct,8);
  ctx.strokeStyle = '#000';
  ctx.strokeRect(x,y,w,8);
}

function escapeHtml(s){ return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
