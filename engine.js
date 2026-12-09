/*
 * Data-driven chess rules engine.
 *
 * Nothing here knows what a "knight" or "pawn" is. Every piece is described as data
 * (see variants.js): how it moves, whether it is royal, whether it promotes, castles,
 * captures en passant, and so on. Boards are data too: any width/height, and
 * blocked squares ("*" in FEN) for custom battlefields.
 *
 * Movement patterns, with [dx, dy] vectors where dy is "forward" for the piece's owner:
 *   { kind: 'leap' | 'ride', vectors: [[dx,dy],...], sym: 'all' | 'lr' | 'none',
 *     mode: 'any' | 'move' | 'capture', range: n (rides only), when: 'unmoved',
 *     blockable: true (leap needs the squares in between empty),
 *     setsEp: true (creates an en-passant square), enPassant: true (may capture en passant) }
 *
 * Abilities (phase 2) plug in through ABILITIES: a piece lists ability names, and the
 * engine calls each ability's hooks (afterMove for now) with the new state.
 */
(function (root) {
  'use strict';

  const FILES = 'abcdefghijklmnopqrstuvwxyz';
  const opp = c => (c === 'w' ? 'b' : 'w');
  const ABILITIES = {}; // name -> { afterMove(state, move, piece) } ; filled in later phases

  function expand(vectors, sym) {
    const out = [], seen = new Set();
    const add = (x, y) => { const k = x + ',' + y; if (!seen.has(k)) { seen.add(k); out.push([x, y]); } };
    for (const [a, b] of vectors) {
      if (sym === 'none') add(a, b);
      else if (sym === 'lr') { add(a, b); add(-a, b); }
      else for (const [x, y] of [[a, b], [b, a]]) for (const sx of [1, -1]) for (const sy of [1, -1]) add(x * sx, y * sy);
    }
    return out;
  }

  function compileVariant(v) {
    if (v._compiled) return v;
    const pieces = {};
    for (const [id, d] of Object.entries(v.pieces)) {
      pieces[id] = {
        ...d, id,
        patterns: (d.moves || []).map(m => ({ kind: 'leap', mode: 'any', sym: 'all', ...m, dirs: expand(m.vectors, m.sym || 'all') })),
      };
    }
    return { ...v, pieces, _compiled: true };
  }

  const gcd = (a, b) => { a = Math.abs(a); b = Math.abs(b); while (b) [a, b] = [b, a % b]; return a; };
  const inside = (s, x, y) => x >= 0 && y >= 0 && x < s.w && y < s.h;
  const xy = (s, i) => [i % s.w, (i / s.w) | 0];
  const sqName = (s, i) => FILES[i % s.w] + (((i / s.w) | 0) + 1);

  function pathClear(s, x, y, vx, vy) {
    const g = gcd(vx, vy);
    if (g <= 1) return true;
    const sx = vx / g, sy = vy / g;
    for (let k = 1; k < g; k++) {
      const i = (y + sy * k) * s.w + x + sx * k;
      if (s.board[i] || s.blocked[i]) return false;
    }
    return true;
  }

  /* ---------- FEN ---------- */
  function fromFEN(variant, fen) {
    const V = compileVariant(variant);
    const [placement, turn = 'w', castling = '-', ep = '-', half = '0', full = '1'] = fen.trim().split(/\s+/);
    const w = V.width, h = V.height;
    const board = Array(w * h).fill(null), blocked = Array(w * h).fill(false);
    const rows = placement.split('/');
    if (rows.length !== h) throw new Error('FEN has ' + rows.length + ' ranks, board has ' + h);
    rows.forEach((row, r) => {
      const y = h - 1 - r; let x = 0, m;
      const re = /(\d+)|(\*)|([A-Za-z])/g;
      while ((m = re.exec(row))) {
        if (m[1]) x += +m[1];
        else if (m[2]) { blocked[y * w + x] = true; x++; }
        else {
          const id = m[3].toUpperCase();
          if (!V.pieces[id]) throw new Error('Unknown piece ' + m[3]);
          board[y * w + x] = { t: id, c: m[3] === id ? 'w' : 'b', m: true };
          x++;
        }
      }
      if (x !== w) throw new Error('FEN rank ' + (y + 1) + ' has ' + x + ' files');
    });
    // Pieces on their home rank (pawns) count as unmoved.
    board.forEach((p, i) => {
      if (!p) return;
      const d = V.pieces[p.t], y = (i / w) | 0;
      if (d.homeRank != null && (p.c === 'w' ? y : h - 1 - y) === d.homeRank) p.m = false;
    });
    // Castling rights mark the royal and the chosen partner as unmoved.
    for (const ch of castling === '-' ? '' : castling) {
      const c = ch === ch.toUpperCase() ? 'w' : 'b', y = c === 'w' ? 0 : h - 1;
      let kx = -1;
      for (let x = 0; x < w; x++) { const p = board[y * w + x]; if (p && p.c === c && V.pieces[p.t].castle) kx = x; }
      if (kx < 0) continue;
      const side = ch.toUpperCase();
      const xs = side === 'K' ? [...Array(w - kx - 1)].map((_, j) => w - 1 - j) : [...Array(kx)].map((_, j) => j);
      const rx = xs.find(x => { const p = board[y * w + x]; return p && p.c === c && V.pieces[p.t].castlePartner; });
      if (rx == null) continue;
      board[y * w + kx].m = false; board[y * w + rx].m = false;
    }
    const s = { V, w, h, board, blocked, turn, ep: null, epVictim: null, half: +half, full: +full };
    if (ep !== '-') {
      const ex = FILES.indexOf(ep[0]), ey = +ep.slice(1) - 1;
      s.ep = ey * w + ex;
      s.epVictim = s.ep + (turn === 'w' ? -w : w); // the pawn that just moved belongs to the other side
    }
    return s;
  }

  function toFEN(s) {
    const rows = [];
    for (let y = s.h - 1; y >= 0; y--) {
      let row = '', e = 0;
      for (let x = 0; x < s.w; x++) {
        const i = y * s.w + x, p = s.board[i];
        if (!p && !s.blocked[i]) { e++; continue; }
        if (e) { row += e; e = 0; }
        row += s.blocked[i] ? '*' : p.c === 'w' ? p.t : p.t.toLowerCase();
      }
      if (e) row += e;
      rows.push(row);
    }
    let cr = '';
    for (const c of ['w', 'b']) for (const r of castleRights(s, c)) cr += c === 'w' ? r : r.toLowerCase();
    return [rows.join('/'), s.turn, cr || '-', s.ep != null ? sqName(s, s.ep) : '-', s.half, s.full].join(' ');
  }

  function castleRights(s, c) {
    const out = [], y = c === 'w' ? 0 : s.h - 1;
    for (let x = 0; x < s.w; x++) {
      const k = s.board[y * s.w + x];
      if (!k || k.c !== c || k.m || !s.V.pieces[k.t].castle) continue;
      for (let rx = 0; rx < s.w; rx++) {
        const r = s.board[y * s.w + rx];
        if (r && r.c === c && !r.m && s.V.pieces[r.t].castlePartner) out.push(rx > x ? 'K' : 'Q');
      }
    }
    return [...new Set(out)].sort();
  }

  /* ---------- move generation ---------- */
  function addMove(s, out, mv) {
    const d = s.V.pieces[mv.piece];
    if (d.promotion) {
      const ty = (mv.to / s.w) | 0;
      if (ty === (mv.color === 'w' ? s.h - 1 : 0)) { for (const t of d.promotion) out.push({ ...mv, promo: t }); return; }
    }
    out.push(mv);
  }

  function pseudoMoves(s, from, out = []) {
    const p = s.board[from], d = s.V.pieces[p.t], f = p.c === 'w' ? 1 : -1;
    const [x, y] = xy(s, from);
    for (const pat of d.patterns) {
      if (pat.when === 'unmoved' && p.m) continue;
      const max = pat.kind === 'ride' ? pat.range || Infinity : 1;
      for (const [dx, dy] of pat.dirs) {
        const vx = dx * f, vy = dy * f;
        if (pat.kind === 'leap' && pat.blockable && !pathClear(s, x, y, vx, vy)) continue;
        for (let k = 1; k <= max; k++) {
          const tx = x + vx * k, ty = y + vy * k;
          if (!inside(s, tx, ty)) break;
          const to = ty * s.w + tx;
          if (s.blocked[to]) break;
          const q = s.board[to];
          const base = { from, to, piece: p.t, color: p.c, capture: null, capSq: null };
          if (!q) {
            if (pat.mode !== 'capture') {
              const mv = { ...base };
              if (pat.setsEp && vx % 2 === 0 && vy % 2 === 0) mv.setEp = (y + vy / 2) * s.w + x + vx / 2;
              addMove(s, out, mv);
            } else if (pat.enPassant && to === s.ep) {
              const v = s.board[s.epVictim];
              if (v && v.c !== p.c) addMove(s, out, { ...base, capture: v.t, capSq: s.epVictim, ep: true });
            }
            continue;
          }
          if (q.c !== p.c && pat.mode !== 'move') addMove(s, out, { ...base, capture: q.t, capSq: to });
          break;
        }
      }
    }
    if (d.castle && !p.m) castleMoves(s, from, out);
    return out;
  }

  function castleMoves(s, from, out) {
    const p = s.board[from], [x, y] = xy(s, from), enemy = opp(p.c);
    if (isAttacked(s, from, enemy)) return;
    for (const dir of [1, -1]) {
      let rx = x + dir;
      while (inside(s, rx, y) && !s.board[y * s.w + rx] && !s.blocked[y * s.w + rx]) rx += dir;
      if (!inside(s, rx, y)) continue;
      const ri = y * s.w + rx, r = s.board[ri];
      if (!r || r.c !== p.c || r.m || !s.V.pieces[r.t].castlePartner) continue;
      const kx = x + 2 * dir, rtx = kx - dir;
      if (!inside(s, kx, y)) continue;
      const kTo = y * s.w + kx, rTo = y * s.w + rtx;
      if ([kTo, rTo].some(t => t !== from && t !== ri && (s.board[t] || s.blocked[t]))) continue;
      let ok = true;
      for (let cx = x + dir; ; cx += dir) {
        if (isAttacked(s, y * s.w + cx, enemy)) { ok = false; break; }
        if (cx === kx) break;
      }
      if (ok) out.push({ from, to: kTo, piece: p.t, color: p.c, capture: null, capSq: null, castle: { from: ri, to: rTo, side: dir > 0 ? 'K' : 'Q' } });
    }
  }

  function attacks(s, from, tx, ty) {
    const p = s.board[from], d = s.V.pieces[p.t], f = p.c === 'w' ? 1 : -1;
    const [x, y] = xy(s, from), ddx = tx - x, ddy = ty - y;
    for (const pat of d.patterns) {
      if (pat.mode === 'move' || (pat.when === 'unmoved' && p.m)) continue;
      for (const [dx, dy] of pat.dirs) {
        const vx = dx * f, vy = dy * f;
        if (pat.kind === 'leap') {
          if (vx === ddx && vy === ddy && (!pat.blockable || pathClear(s, x, y, vx, vy))) return true;
          continue;
        }
        const k = vx !== 0 ? ddx / vx : ddy / vy;
        if (!Number.isInteger(k) || k < 1 || ddx !== vx * k || ddy !== vy * k || k > (pat.range || Infinity)) continue;
        let clear = true;
        for (let j = 1; j < k; j++) {
          const i = (y + vy * j) * s.w + x + vx * j;
          if (s.board[i] || s.blocked[i]) { clear = false; break; }
        }
        if (clear) return true;
      }
    }
    return false;
  }

  function isAttacked(s, sq, by) {
    const [tx, ty] = xy(s, sq);
    for (let i = 0; i < s.board.length; i++) {
      const p = s.board[i];
      if (p && p.c === by && attacks(s, i, tx, ty)) return true;
    }
    return false;
  }

  function royals(s, c) {
    const r = [];
    s.board.forEach((p, i) => { if (p && p.c === c && s.V.pieces[p.t].royal) r.push(i); });
    return r;
  }
  const inCheck = (s, c = s.turn) => royals(s, c).some(i => isAttacked(s, i, opp(c)));

  function applyMove(s, mv) {
    const b = s.board.slice(), p = b[mv.from];
    if (mv.capSq != null) b[mv.capSq] = null;
    b[mv.from] = null;
    if (mv.castle) { const r = b[mv.castle.from]; b[mv.castle.from] = null; b[mv.castle.to] = { ...r, m: true }; }
    b[mv.to] = { t: mv.promo || p.t, c: p.c, m: true };
    const d = s.V.pieces[p.t];
    const n = {
      ...s, board: b, turn: opp(s.turn),
      ep: mv.setEp != null ? mv.setEp : null, epVictim: mv.setEp != null ? mv.to : null,
      half: d.resetsClock || mv.capture ? 0 : s.half + 1,
      full: s.full + (s.turn === 'b' ? 1 : 0),
    };
    for (const a of d.abilities || []) if (ABILITIES[a] && ABILITIES[a].afterMove) ABILITIES[a].afterMove(n, mv, b[mv.to]);
    return n;
  }

  function legalMoves(s) {
    const out = [];
    s.board.forEach((p, i) => { if (p && p.c === s.turn) pseudoMoves(s, i, out); });
    return out.filter(m => !inCheck(applyMove(s, m), s.turn));
  }

  /* ---------- draws, notation ---------- */
  function insufficientMaterial(s) {
    const minors = [];
    for (let i = 0; i < s.board.length; i++) {
      const p = s.board[i];
      if (!p) continue;
      const d = s.V.pieces[p.t];
      if (d.royal) continue;
      if (!d.minor) return false;
      minors.push({ d, i });
    }
    if (minors.length <= 1) return true;
    const colours = new Set(minors.map(({ d, i }) => (d.colorbound ? (((i % s.w) + ((i / s.w) | 0)) % 2) : 'x')));
    return colours.size === 1 && !colours.has('x');
  }

  function positionKey(s, legal) {
    const epLive = s.ep != null && (legal || legalMoves(s)).some(m => m.ep);
    const pc = s.board.map((p, i) => (s.blocked[i] ? '*' : p ? (p.c === 'w' ? p.t : p.t.toLowerCase()) : '.')).join('');
    return pc + ' ' + s.turn + ' ' + castleRights(s, 'w').join('') + castleRights(s, 'b').join('').toLowerCase() + ' ' + (epLive ? s.ep : '-');
  }

  function san(s, mv, legal) {
    let out;
    if (mv.castle) out = mv.castle.side === 'K' ? 'O-O' : 'O-O-O';
    else {
      const d = s.V.pieces[mv.piece], to = sqName(s, mv.to);
      if (!d.letter) out = (mv.capture ? FILES[mv.from % s.w] + 'x' : '') + to;
      else {
        const others = legal.filter(m => m.piece === mv.piece && m.to === mv.to && m.from !== mv.from && !m.castle);
        let dis = '';
        if (others.length) {
          const fx = mv.from % s.w, fy = (mv.from / s.w) | 0;
          if (!others.some(m => m.from % s.w === fx)) dis = FILES[fx];
          else if (!others.some(m => ((m.from / s.w) | 0) === fy)) dis = String(fy + 1);
          else dis = sqName(s, mv.from);
        }
        out = d.letter + dis + (mv.capture ? 'x' : '') + to;
      }
      if (mv.promo) out += '=' + s.V.pieces[mv.promo].letter;
    }
    const n = applyMove(s, mv);
    if (inCheck(n)) out += legalMoves(n).length ? '+' : '#';
    return out;
  }

  const uci = (s, m) => sqName(s, m.from) + sqName(s, m.to) + (m.promo ? m.promo.toLowerCase() : '');

  /* ---------- a game: history, status, undo ---------- */
  class Game {
    constructor(variant, fen) {
      this.V = compileVariant(variant);
      this.startFEN = fen || this.V.startFEN;
      this.reset();
    }
    reset() { this.states = [fromFEN(this.V, this.startFEN)]; this.moves = []; this.keys = []; this.ended = null; this._refresh(); }
    get state() { return this.states[this.states.length - 1]; }
    _refresh() {
      const s = this.state;
      this.legal = legalMoves(s);
      this.keys[this.states.length - 1] = positionKey(s, this.legal);
      this.keys.length = this.states.length;
      this.status = this._status();
    }
    _status() {
      const s = this.state, check = inCheck(s);
      if (this.ended) return { over: true, check, ...this.ended };
      if (!this.legal.length) return check
        ? { over: true, check, winner: opp(s.turn), reason: 'checkmate' }
        : { over: true, check, winner: null, reason: 'stalemate' };
      if (insufficientMaterial(s)) return { over: true, check, winner: null, reason: 'insufficient material' };
      if (s.half >= 100) return { over: true, check, winner: null, reason: 'fifty-move rule' };
      const key = this.keys[this.keys.length - 1];
      if (this.keys.filter(k => k === key).length >= 3) return { over: true, check, winner: null, reason: 'threefold repetition' };
      return { over: false, check };
    }
    play(mv) {
      if (this.status.over) return false;
      const s = this.state;
      const rec = { ...mv, san: san(s, mv, this.legal), uci: uci(s, mv) };
      this.states.push(applyMove(s, mv));
      this.moves.push(rec);
      this._refresh();
      return rec;
    }
    playUci(str) {
      const m = this.legal.find(m => uci(this.state, m) === str);
      return m ? this.play(m) : false;
    }
    undo() {
      if (this.ended) { this.ended = null; this._refresh(); return true; }
      if (this.states.length < 2) return false;
      this.states.pop(); this.moves.pop(); this._refresh();
      return true;
    }
    resign(color) { this.ended = { winner: opp(color), reason: 'resignation' }; this.status = this._status(); }
    agreeDraw() { this.ended = { winner: null, reason: 'agreement' }; this.status = this._status(); }
    result() {
      const st = this.status;
      if (!st.over) return '*';
      return st.winner === 'w' ? '1-0' : st.winner === 'b' ? '0-1' : '1/2-1/2';
    }
    pgn(date) {
      const head = [['Event', 'Casual game'], ['Date', date || '????.??.??'], ['White', 'White'], ['Black', 'Black'], ['Result', this.result()]];
      if (this.startFEN !== this.V.startFEN) head.push(['SetUp', '1'], ['FEN', this.startFEN]);
      let body = '', n = this.states[0].full, black = this.states[0].turn === 'b';
      if (black && this.moves.length) body += n + '... ';
      this.moves.forEach((m, i) => {
        const white = (i % 2 === 0) !== black;
        if (white) body += n + '. ';
        body += m.san + ' ';
        if (!white) n++;
      });
      return head.map(([k, v]) => `[${k} "${v}"]`).join('\n') + '\n\n' + (body + this.result()).trim() + '\n';
    }
  }

  const api = {
    FILES, ABILITIES, compileVariant, fromFEN, toFEN, legalMoves, pseudoMoves, applyMove, isAttacked, inCheck,
    royals, insufficientMaterial, positionKey, san, uci, sqName, Game, opp,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ChessEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);