// The three interactions of docs/SPEC.md section 1 - nothing else in the worlds is clickable (floors only walk):
//   fridge.js   action="fridge"          open / close the fridge, interior lights up, eggs inside
//   tarot.js    action="tarot"           fan the 22 painted cards, draw one
//   enter.js    action="enter_painting"  dissolve from the flat painting into its world
// Esc: gathers the tarot cards, closes the fridge, or leaves a painting world (in that order).

import { installFridge } from './fridge.js';
import { installTarot } from './tarot.js';
import { installEnter } from './enter.js';

export function installInteractions(engine) {
  const fridge = installFridge(engine);
  const tarot = installTarot(engine);
  const enter = installEnter(engine);

  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.metaKey || e.ctrlKey || e.altKey) return;
    if (enter.busy()) return;
    if (tarot.active()) tarot.gather();
    else if (fridge.isOpen()) fridge.close();
    else if (engine.worlds.current && engine.worlds.current.id !== engine.worlds.hub) engine.returnToHub();
  });

  return { fridge, tarot, enter };
}
