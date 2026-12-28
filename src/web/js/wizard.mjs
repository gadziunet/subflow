import {h} from './dom.mjs';
import {t} from './i18n.mjs';

// Step-by-step flow: a bar with all steps (done / current / later) and one screen at a time.
// `current` may equal labels.length: every step is done (the final "added to queue" screen).
export function stepper(labels, current) {
  return h('ol', {class: 'steps', 'aria-label': t('wizard.steps')}, labels.map((label, i) => {
    const state = i < current ? 'done' : i === current ? 'current' : 'todo';
    return h('li', {class: 'step ' + state, 'aria-current': state === 'current' ? 'step' : null},
      h('span', {class: 'step-dot', 'aria-hidden': 'true'}, state === 'done' ? '✓' : String(i + 1)),
      h('span', {class: 'step-text'},
        h('small', {}, t('wizard.step', {n: i + 1}) + (state === 'done' ? ' · ' + t('wizard.done') : '')),
        h('strong', {}, label)));
  }));
}

// Bottom bar of a step: "Back" (or other elements) on the left, the main action (and extras) on the right.
// `left` is a function (shows the Back button), an element, or null.
export function stepNav(left, ...right) {
  const start = typeof left === 'function' ? h('button', {type: 'button', class: 'step-back', onclick: left}, t('wizard.back')) : left || h('span');
  return h('div', {class: 'step-nav'},
    start,
    h('div', {class: 'actions'}, right));
}
