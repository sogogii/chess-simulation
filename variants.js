/*
 * Game data: pieces and boards. Phase 2 adds custom pieces and battlefields here,
 * without touching the engine.
 */
(function (root) {
  'use strict';

  const PIECES = {
    K: { name: 'King', letter: 'K', glyph: '♚', value: 0, royal: true, castle: true,
         moves: [{ kind: 'leap', vectors: [[1, 0], [1, 1]] }] },
    Q: { name: 'Queen', letter: 'Q', glyph: '♛', value: 9,
         moves: [{ kind: 'ride', vectors: [[1, 0], [1, 1]] }] },
    R: { name: 'Rook', letter: 'R', glyph: '♜', value: 5, castlePartner: true,
         moves: [{ kind: 'ride', vectors: [[1, 0]] }] },
    B: { name: 'Bishop', letter: 'B', glyph: '♝', value: 3, minor: true, colorbound: true,
         moves: [{ kind: 'ride', vectors: [[1, 1]] }] },
    N: { name: 'Knight', letter: 'N', glyph: '♞', value: 3, minor: true,
         moves: [{ kind: 'leap', vectors: [[1, 2]] }] },
    P: { name: 'Pawn', letter: '', glyph: '♟', value: 1, homeRank: 1, resetsClock: true,
         promotion: ['Q', 'R', 'B', 'N'],
         moves: [
           { kind: 'leap', vectors: [[0, 1]], sym: 'none', mode: 'move' },
           { kind: 'leap', vectors: [[0, 2]], sym: 'none', mode: 'move', when: 'unmoved', blockable: true, setsEp: true },
           { kind: 'leap', vectors: [[1, 1]], sym: 'lr', mode: 'capture', enPassant: true },
         ] },
  };

  const STANDARD = {
    id: 'standard', name: 'Standard chess', width: 8, height: 8,
    startFEN: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    pieces: PIECES,
  };

  const api = { PIECES, STANDARD, VARIANTS: { standard: STANDARD } };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ChessVariants = api;
})(typeof window !== 'undefined' ? window : globalThis);