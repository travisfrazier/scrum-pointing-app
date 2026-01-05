// Planning Poker SPA - Firebase Firestore client
// State machine: idle → session-created → joined → voting → revealed → reset (→ voting)

// Firebase initialization
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js";
import {
  getFirestore,
  doc,
  setDoc,
  getDoc,
  updateDoc,
  collection,
  addDoc,
  onSnapshot,
  query,
  where,
  getDocs,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";

// FIREBASE_CONFIG is defined in config.js

const ui = {
  landing: document.getElementById('landing'),
  landingMsg: document.getElementById('landingMsg'),
  createSessionBtn: document.getElementById('createSessionBtn'),
  joinInput: document.getElementById('joinInput'),
  joinGoBtn: document.getElementById('joinGoBtn'),

  sessionView: document.getElementById('sessionView'),
  sessionIdLabel: document.getElementById('sessionIdLabel'),
  shareUrl: document.getElementById('shareUrl'),
  copyShareBtn: document.getElementById('copyShareBtn'),
  copyHostShareBtn: document.getElementById('copyHostShareBtn'),

  joinPanel: document.getElementById('joinPanel'),
  nameInput: document.getElementById('nameInput'),
  joinBtn: document.getElementById('joinBtn'),
  joinMsg: document.getElementById('joinMsg'),

  revealBtn: document.getElementById('revealBtn'),
  resetBtn: document.getElementById('resetBtn'),
  endBtn: document.getElementById('endBtn'),
  hostHint: document.getElementById('hostHint'),

  roundLabel: document.getElementById('roundLabel'),
  revealStatus: document.getElementById('revealStatus'),

  deck: document.getElementById('deck'),

  participantsList: document.getElementById('participantsList'),
  votesGrid: document.getElementById('votesGrid'),

  results: document.getElementById('results'),
  avgVal: document.getElementById('avgVal'),
  minVal: document.getElementById('minVal'),
  maxVal: document.getElementById('maxVal'),
  spreadVal: document.getElementById('spreadVal'),

  sessionMsg: document.getElementById('sessionMsg'),
};

const VALUES = ["0", "0.5", "1", "2", "3", "5", "8", "13", "20", "40", "100", "?"];

const state = {
  app: null,
  db: null,
  sessionId: null,
  adminToken: null,
  isHost: false,
  hostParticipantId: null,
  round: 1,
  reveal: false,
  ended: false,
  participantId: null,
  participantName: null,
  currentVote: null,
  myVoteRound: null,
  listeners: { session: null, participants: null, votes: null },
  participants: new Map(), // id -> {name}
  votes: new Map(), // participantId -> value for current round
};

function uuidv4() {
  const cryptoObj = window.crypto || window.msCrypto;
  const bytes = new Uint8Array(16);
  cryptoObj.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}

function parseRouting() {
  const params = new URLSearchParams(location.search);
  let sid = params.get('session');
  let admin = params.get('admin');
  if (!sid && location.hash) {
    const hash = new URLSearchParams(location.hash.replace(/^#/, ''));
    sid = hash.get('session');
    admin = hash.get('admin');
  }
  return { sessionId: sid, adminToken: admin };
}

function updateUrl(sessionId, adminToken) {
  const url = new URL(location.href);
  url.searchParams.set('session', sessionId);
  if (adminToken) url.searchParams.set('admin', adminToken);
  history.replaceState({}, '', url.toString());
}

function shareLink(sessionId, adminToken) {
  const base = `${location.origin}${location.pathname}`;
  const url = new URL(base);
  url.searchParams.set('session', sessionId);
  if (adminToken) url.searchParams.set('admin', adminToken);
  return url.toString();
}

function setMessage(el, msg) {
  el.textContent = msg || '';
}

function requireConfig() {
  if (!window.FIREBASE_CONFIG || !window.FIREBASE_CONFIG.projectId) {
    setMessage(ui.landingMsg, 'Add Firebase credentials in config.js to enable realtime.');
    return false;
  }
  return true;
}

async function initFirebase() {
  try {
    state.app = initializeApp(window.FIREBASE_CONFIG);
    state.db = getFirestore(state.app);
    return true;
  } catch (e) {
    console.error(e);
    setMessage(ui.landingMsg, 'Failed to initialize backend. Check config.js.');
    return false;
  }
}

function setAppStateVisibility() {
  const joined = !!state.participantId && !!state.participantName;
  ui.joinPanel.hidden = joined;
  ui.sessionView.hidden = !state.sessionId;
  ui.results.hidden = !state.reveal;
  ui.revealStatus.textContent = state.reveal ? 'Revealed' : (state.ended ? 'Ended' : 'Voting');
  ui.roundLabel.textContent = String(state.round);
}

function renderDeck() {
  ui.deck.innerHTML = '';
  VALUES.forEach(v => {
    const btn = document.createElement('button');
    btn.className = 'card';
    btn.textContent = v;
    btn.setAttribute('aria-label', `Vote ${v}`);
    btn.tabIndex = 0;
    btn.addEventListener('click', () => castVote(v));
    btn.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); castVote(v); } });
    btn.disabled = !state.sessionId || !state.participantId || state.reveal || state.ended;
    if (state.currentVote === v && state.myVoteRound === state.round) {
      btn.classList.add('selected');
    }
    ui.deck.appendChild(btn);
  });
}

function renderParticipants() {
  const list = ui.participantsList;
  list.innerHTML = '';
  const ids = [...state.participants.keys()].sort((a, b) => state.participants.get(a).name.localeCompare(state.participants.get(b).name));
  ids.forEach(id => {
    const li = document.createElement('li');
    const name = state.participants.get(id)?.name || id;
    const voted = state.votes.has(id);
    const left = document.createElement('span'); left.textContent = name; left.className = 'mono';
    if (state.hostParticipantId && id === state.hostParticipantId) {
      const badge = document.createElement('span');
      badge.className = 'tag';
      badge.textContent = 'Host';
      badge.style.marginLeft = '8px';
      left.appendChild(badge);
    }
    const right = document.createElement('span'); right.textContent = voted ? 'Voted' : 'Not yet'; right.className = 'status' + (voted ? ' voted' : '');
    li.appendChild(left); li.appendChild(right);
    list.appendChild(li);
  });
}

function renderResults() {
  ui.votesGrid.innerHTML = '';
  const items = [];
  state.participants.forEach((p, id) => {
    const val = state.votes.get(id);
    items.push({ name: p.name, val });
  });
  items.forEach(({name, val}) => {
    const row = document.createElement('div'); row.className = 'vote';
    const n = document.createElement('span'); n.className = 'mono'; n.textContent = name;
    const v = document.createElement('span'); v.className = 'val'; v.textContent = val ?? '-';
    row.appendChild(n); row.appendChild(v);
    ui.votesGrid.appendChild(row);
  });
  const numeric = items.map(i => i.val).filter(v => v !== undefined && v !== '?' ).map(Number);
  if (numeric.length) {
    const avg = (numeric.reduce((a,b)=>a+b,0)/numeric.length);
    const min = Math.min(...numeric);
    const max = Math.max(...numeric);
    ui.avgVal.textContent = Number.isFinite(avg) ? avg.toFixed(2) : '-';
    ui.minVal.textContent = Number.isFinite(min) ? String(min) : '-';
    ui.maxVal.textContent = Number.isFinite(max) ? String(max) : '-';
    const spread = max - min;
    ui.spreadVal.textContent = spread === 0 ? 'Aligned' : 'Varied';
    ui.results.classList.toggle('spread', spread !== 0);
  } else {
    ui.avgVal.textContent = '-'; ui.minVal.textContent = '-'; ui.maxVal.textContent = '-'; ui.spreadVal.textContent = '-';
    ui.results.classList.remove('spread');
  }
}

function restoreLocal() {
  try {
    const name = localStorage.getItem('pp_name');
    const pid = localStorage.getItem('pp_pid');
    const last = localStorage.getItem('pp_last_session');
    if (name) ui.nameInput.value = name;
    if (pid && last && last === state.sessionId) {
      state.participantId = pid;
      state.participantName = name || null;
    }
  } catch {}
}

function saveLocal() {
  try {
    if (state.participantName) localStorage.setItem('pp_name', state.participantName);
    if (state.participantId) localStorage.setItem('pp_pid', state.participantId);
    if (state.sessionId) localStorage.setItem('pp_last_session', state.sessionId);
  } catch {}
}

function isValidName(name) {
  return !!name && name.trim().length >= 2 && name.trim().length <= 32;
}

function computeShareAndHeader() {
  ui.sessionIdLabel.textContent = state.sessionId || '';
  // Always display participant-safe link without admin token
  ui.shareUrl.value = shareLink(state.sessionId, null);
}

async function createSession() {
  if (!state.db) {
    setMessage(ui.landingMsg, 'Backend not initialized. Check config.js and reload.');
    return;
  }
  const sessionId = uuidv4();
  const adminToken = uuidv4();
  const sessionRef = doc(state.db, 'sessions', sessionId);
  try {
    await setDoc(sessionRef, {
      sessionId,
      adminToken,
      round: 1,
      reveal: false,
      ended: false,
      createdAt: serverTimestamp(),
    });
    state.sessionId = sessionId;
    state.adminToken = adminToken;
    state.isHost = true;
    updateUrl(sessionId, adminToken);
    computeShareAndHeader();
    attachSessionListeners();
    setMessage(ui.sessionMsg, 'Session created. Share the link.');
    ui.landing.hidden = true;
    ui.sessionView.hidden = false;
  } catch (e) {
    console.error(e);
    const msg = (e && e.message) ? e.message.toLowerCase() : '';
    const isPerm = (e && e.code === 'permission-denied') || /insufficient permissions|permission/.test(msg);
    if (isPerm) {
      setMessage(ui.landingMsg, 'Firestore rules blocked session creation. Allow writes to sessions/* for testing.');
    } else {
      setMessage(ui.landingMsg, 'Could not create session. Check network/config.');
    }
  }
}

async function ensureUniqueName(name) {
  const col = collection(doc(state.db, 'sessions', state.sessionId), 'participants');
  const q = query(col, where('name', '==', name.trim()));
  const snap = await getDocs(q);
  return snap.empty;
}

async function joinSession(nameRaw) {
  if (!state.db || !state.sessionId) return;
  const name = (nameRaw || '').trim();
  if (!isValidName(name)) { setMessage(ui.joinMsg, 'Enter 2–32 characters.'); return; }
  if (!await ensureUniqueName(name)) { setMessage(ui.joinMsg, 'Name already taken in this session.'); return; }
  const pid = uuidv4();
  const pRef = doc(collection(doc(state.db, 'sessions', state.sessionId), 'participants'), pid);
  try {
    await setDoc(pRef, { id: pid, name, joinedAt: serverTimestamp(), active: true });
    state.participantId = pid;
    state.participantName = name;
    if (state.isHost && !state.hostParticipantId) {
      const sRef = doc(state.db, 'sessions', state.sessionId);
      try { await updateDoc(sRef, { hostParticipantId: pid }); } catch {}
    }
    saveLocal();
    ui.joinPanel.hidden = true;
    renderDeck();
    setMessage(ui.sessionMsg, `Joined as ${name}.`);
  } catch (e) {
    console.error(e);
    setMessage(ui.joinMsg, 'Failed to join. Try again.');
  }
}

async function castVote(value) {
  if (!state.db || !state.sessionId || !state.participantId || state.reveal || state.ended) return;
  const roundCol = collection(doc(state.db, 'sessions', state.sessionId), 'rounds');
  const votesCol = collection(doc(roundCol, String(state.round)), 'votes');
  const voteRef = doc(votesCol, state.participantId);
  try {
    await setDoc(voteRef, {
      participantId: state.participantId,
      name: state.participantName,
      value,
      round: state.round,
      ts: serverTimestamp(),
    });
    state.currentVote = value;
    state.myVoteRound = state.round;
    renderDeck();
    setMessage(ui.sessionMsg, 'Vote recorded.');
  } catch (e) {
    console.error(e);
    setMessage(ui.sessionMsg, 'Could not record vote.');
  }
}

async function revealVotes() {
  if (!state.isHost || !state.sessionId) return;
  const sRef = doc(state.db, 'sessions', state.sessionId);
  try { await updateDoc(sRef, { reveal: true }); }
  catch (e) { console.error(e); setMessage(ui.sessionMsg, 'Failed to reveal.'); }
}

async function resetRound() {
  if (!state.isHost || !state.sessionId) return;
  const sRef = doc(state.db, 'sessions', state.sessionId);
  try { await updateDoc(sRef, { round: state.round + 1, reveal: false }); }
  catch (e) { console.error(e); setMessage(ui.sessionMsg, 'Failed to reset.'); }
}

async function endSession() {
  if (!state.isHost || !state.sessionId) return;
  const sRef = doc(state.db, 'sessions', state.sessionId);
  try { await updateDoc(sRef, { ended: true, reveal: true }); }
  catch (e) { console.error(e); setMessage(ui.sessionMsg, 'Failed to end session.'); }
}

function detachListeners() {
  Object.values(state.listeners).forEach(unsub => { try { if (typeof unsub === 'function') unsub(); } catch {} });
  state.listeners = { session: null, participants: null, votes: null };
}

function attachSessionListeners() {
  detachListeners();
  const sRef = doc(state.db, 'sessions', state.sessionId);
  state.listeners.session = onSnapshot(sRef, (snap) => {
    if (!snap.exists()) return;
    const data = snap.data();
    state.hostParticipantId = data.hostParticipantId || null;
    const prevRound = state.round;
    state.round = data.round || 1;
    if (state.round !== prevRound) {
      state.currentVote = null;
      state.myVoteRound = null;
    }
    state.reveal = !!data.reveal;
    state.ended = !!data.ended;
    // Host controls visibility
    state.isHost = !!state.adminToken && data.adminToken === state.adminToken;
    ui.revealBtn.disabled = !state.isHost || state.reveal;
    ui.resetBtn.disabled = !state.isHost || state.ended;
    ui.endBtn.disabled = !state.isHost || state.ended;
    ui.copyHostShareBtn.hidden = !state.isHost;
    ui.hostHint.textContent = state.isHost ? 'You are host. Share participant link or copy host link if needed.' : 'You are participant.';
    setAppStateVisibility();
    renderDeck();
    computeShareAndHeader();
    // Votes listener depends on round
    attachVotesListener();
  }, (e) => console.error(e));

  const pCol = collection(sRef, 'participants');
  state.listeners.participants = onSnapshot(pCol, (snap) => {
    state.participants.clear();
    snap.forEach(docu => { const d = docu.data(); state.participants.set(d.id, { name: d.name }); });
    renderParticipants();
    if (state.reveal) renderResults();
  }, (e) => console.error(e));
}

function attachVotesListener() {
  if (state.listeners.votes) { try { state.listeners.votes(); } catch {} }
  const votesCol = collection(doc(state.db, 'sessions', state.sessionId), 'rounds', String(state.round), 'votes');
  state.listeners.votes = onSnapshot(votesCol, (snap) => {
    state.votes.clear();
    snap.forEach(docu => { const d = docu.data(); state.votes.set(d.participantId, d.value); });
    if (state.participantId && state.votes.has(state.participantId)) {
      state.currentVote = state.votes.get(state.participantId);
      state.myVoteRound = state.round;
    }
    renderParticipants();
    renderDeck();
    if (state.reveal) renderResults();
  }, (e) => console.error(e));
}

function goToSession(sessionId, adminToken) {
  state.sessionId = sessionId;
  state.adminToken = adminToken || null;
  restoreLocal();
  computeShareAndHeader();
  ui.landing.hidden = true;
  ui.sessionView.hidden = false;
  attachSessionListeners();
}

function parseSessionIdFromInput(val) {
  if (!val) return null;
  try {
    const url = new URL(val, location.origin);
    const params = new URLSearchParams(url.search);
    const sid = params.get('session') || val;
    return sid;
  } catch {
    return val; // treat raw as id
  }
}

function wireEvents() {
  ui.copyShareBtn.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(ui.shareUrl.value); setMessage(ui.sessionMsg, 'Copied share URL.'); } catch {}
  });
  ui.copyHostShareBtn.addEventListener('click', async () => {
    if (!state.sessionId || !state.adminToken) return;
    try {
      const hostUrl = shareLink(state.sessionId, state.adminToken);
      await navigator.clipboard.writeText(hostUrl);
      setMessage(ui.sessionMsg, 'Copied host link with admin token.');
    } catch {}
  });
  ui.createSessionBtn.addEventListener('click', async () => { await createSession(); });
  ui.joinGoBtn.addEventListener('click', () => {
    const sid = parseSessionIdFromInput(ui.joinInput.value.trim());
    if (!sid) { setMessage(ui.landingMsg, 'Enter a session URL or ID.'); return; }
    updateUrl(sid, null); location.reload();
  });
  ui.joinBtn.addEventListener('click', async () => { await joinSession(ui.nameInput.value); });
  ui.revealBtn.addEventListener('click', async () => { await revealVotes(); });
  ui.resetBtn.addEventListener('click', async () => { await resetRound(); });
  ui.endBtn.addEventListener('click', async () => { await endSession(); });
}

async function main() {
  renderDeck();
  wireEvents();
  if (!requireConfig()) return; // show message until config is provided
  const ok = await initFirebase();
  if (!ok) return;
  const { sessionId, adminToken } = parseRouting();
  if (sessionId) {
    // verify session exists
    const sRef = doc(state.db, 'sessions', sessionId);
    const s = await getDoc(sRef);
    if (s.exists()) {
      state.adminToken = adminToken || null;
      goToSession(sessionId, adminToken);
    } else {
      setMessage(ui.landingMsg, 'Session not found. Create a new one.');
    }
  } else {
    ui.landing.hidden = false;
  }
}

main().catch(console.error);
