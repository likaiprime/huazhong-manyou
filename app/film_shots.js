// Shot list for the film (recorder.js). Quiet and spacious: slow continuous moves, wide lenses, long takes.
// p = camera position, l = point looked at (Blender coords: x east, y north, z up, metres), fov = vertical degrees.
// Layout as built by blender/scenes/layout_main.py: gallery y -10..0 (spotlit), P5 hall north of it, P4 lounge south
// of the threshold at y -10. figs: [{ t, name }] makes a painted figure get up for a stroll (web/app/figures.js).
const N = 10;                                                    // canonical P5: pitch -12 deg looking north
const P5L = [0.8, -0.3 + N * Math.cos(12 * Math.PI / 180), 1.2 - N * Math.sin(12 * Math.PI / 180)];

export const SHOTS = {
  film: [
    { id: 'gallery', world: 'main', type: 'path', seconds: 13, keys: [
      { p: [-0.2, -9.6, 1.5], l: [0.2, 0.0, 1.45], fov: 60 },
      { p: [0.1, -5.6, 1.55], l: [0.4, 4.0, 1.25], fov: 60 },
      { p: [0.35, -0.4, 1.65], l: [0.8, 4.0, 0.95], fov: 58 }] },
    { id: 'crane', world: 'main', type: 'path', seconds: 10, keys: [
      { p: [1.2, 4.6, 3.3], l: [0.8, 1.9, 0.8], fov: 55 },
      { p: [-1.3, 4.5, 2.9], l: [0.75, 1.9, 0.85], fov: 54 },
      { p: [-1.4, 2.0, 1.6], l: [0.8, 1.95, 0.85], fov: 52 },
      { p: [-1.1, 0.4, 1.45], l: [0.8, 2.2, 0.9], fov: 55 }] },
    { id: 'painter', world: 'main', type: 'path', seconds: 7, keys: [
      { p: [-1.1, 0.4, 1.45], l: [0.8, 2.2, 0.9], fov: 55 },
      { p: [0.2, -0.5, 1.3], l: [0.8, 6.0, 0.2], fov: 57 },
      { p: [0.8, -0.3, 1.2], l: P5L, fov: 58 },
      { p: [0.8, -0.3, 1.2], l: P5L, fov: 58 }] },
    { id: 'stroll', world: 'main', type: 'path', seconds: 16, figs: [{ t: 0.6, name: 'F5L' }], keys: [
      { p: [-0.9, -1.4, 1.75], l: [0.6, 2.0, 0.85], fov: 58 },
      { p: [-1.5, -0.6, 1.8], l: [0.6, 2.2, 0.8], fov: 58 },
      { p: [-2.0, 0.2, 1.85], l: [0.7, 2.4, 0.8], fov: 58 }] },
    { id: 'terrace', world: 'main', type: 'path', seconds: 10, keys: [
      { p: [3.75, 0.0, 1.7], l: [4.7, 2.6, 0.45], fov: 56 },
      { p: [3.65, 0.9, 1.4], l: [5.0, 2.7, 0.3], fov: 54 },
      { p: [3.5, 1.7, 1.05], l: [5.5, 2.8, 0.2], fov: 52 }] },
    { id: 'fridge', world: 'main', type: 'path', seconds: 7, at: { t: 2.0, act: 'fridge_open' }, keys: [
      { p: [2.3, 0.1, 1.45], l: [1.62, 1.95, 0.35], fov: 50 },
      { p: [2.0, 0.4, 1.25], l: [1.62, 1.95, 0.32], fov: 48 },
      { p: [1.75, 0.65, 1.1], l: [1.6, 1.95, 0.3], fov: 46 }] },
    { id: 'tarot', world: 'main', type: 'path', seconds: 9, at: { t: 0.8, act: 'tarot_draw' }, keys: [
      { p: [0.2, 2.8, 1.65], l: [0.93, 4.46, 0.6], fov: 52 },
      { p: [0.6, 3.1, 1.5], l: [0.95, 4.4, 0.65], fov: 50 },
      { p: [0.85, 3.3, 1.35], l: [0.95, 4.35, 0.68], fov: 48 }] },
    { id: 'helix', world: 'main', type: 'path', seconds: 8, keys: [
      { p: [0.9, -6.6, 1.55], l: [3.2, -4.9, 1.6], fov: 52 },
      { p: [1.6, -5.6, 1.55], l: [3.2, -4.9, 1.58], fov: 50 },
      { p: [2.05, -4.95, 1.55], l: [3.2, -4.9, 1.55], fov: 50 }] },
    { id: 'p6', world: 'p6', type: 'path', seconds: 11, keys: [
      { p: [0, -19, 1.5], l: [0.25, 0, 1.5], fov: 45 },
      { p: [-2.6, -11, 1.45], l: [0.25, 0, 5.0], fov: 52 },
      { p: [-5.0, -5.5, 1.3], l: [0.25, 0, 9.0], fov: 58 }] },
    { id: 'web', world: 'main', type: 'path', seconds: 8, keys: [
      { p: [-1.4, -4.6, 1.6], l: [-3.2, -3.0, 1.58], fov: 52 },
      { p: [-1.75, -3.0, 1.55], l: [-3.2, -3.0, 1.55], fov: 50 },
      { p: [-1.4, -1.4, 1.5], l: [-3.2, -3.0, 1.55], fov: 52 }] },
    { id: 'p7', world: 'p7', type: 'path', seconds: 11, keys: [
      { p: [0, -3, 1.5], l: [0, 6.14, 5.57], fov: 55 },
      { p: [1.6, -1.6, 1.45], l: [-1.0, 5.0, 4.6], fov: 58 },
      { p: [3.0, 0.6, 1.35], l: [-2.5, 3.5, 4.8], fov: 60 }] },
    { id: 'lounge', world: 'main', type: 'path', seconds: 14, figs: [{ t: 1.2, name: 'F4A' }], keys: [
      { p: [0.0, -9.3, 1.0], l: [0.0, -13.3, 0.55], fov: 57 },
      { p: [1.5, -10.4, 1.9], l: [-0.3, -13.0, 0.4], fov: 55 },
      { p: [2.3, -13.2, 1.8], l: [-0.6, -13.2, 0.25], fov: 54 },
      { p: [1.2, -15.3, 1.3], l: [-0.8, -13.2, 0.25], fov: 54 }] },
    { id: 'p1in', world: 'main', type: 'path', seconds: 5, keys: [
      { p: [0.6, -8.5, 1.55], l: [-3.2, -7.6, 1.55], fov: 55 },
      { p: [-0.9, -7.6, 1.55], l: [-3.2, -7.6, 1.55], fov: 52 }] },
    { id: 'p1', world: 'p1', type: 'path', seconds: 10, keys: [
      { p: [0, -5, 1.5], l: [0, 5, 1.5], fov: 55 },
      { p: [0.4, -3.0, 1.7], l: [-0.2, 5, 1.4], fov: 58 },
      { p: [0.6, -1.2, 1.9], l: [-0.6, 5, 1.2], fov: 60 }] },
    { id: 'p2', world: 'p2', type: 'path', seconds: 10, figs: [{ t: 0.8, name: 'F2' }], keys: [
      { p: [0.17, -1.98, 1.49], l: [0.17, 1.5, 0.5], fov: 50 },
      { p: [-0.9, -1.6, 1.65], l: [0.2, 1.2, 0.6], fov: 52 },
      { p: [-2.0, -0.6, 1.8], l: [0.3, 1.0, 0.6], fov: 54 }] },
    { id: 'p3', world: 'p3', type: 'path', seconds: 10, figs: [{ t: 0.8, name: 'F3' }], keys: [
      { p: [0.08, -2.35, 0.74], l: [0.5, 2.0, 0.65], fov: 50 },
      { p: [1.2, -2.8, 1.4], l: [0.4, 1.5, 0.6], fov: 53 },
      { p: [2.4, -3.3, 2.2], l: [0.2, 1.0, 0.5], fov: 56 }] },
  ],
};
