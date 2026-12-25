// The rules for scores in single player games. These games run entirely in the player's
// browser, so a score could be made up. Every game starts with a note from the site saying
// when it began, and each game here has a check that turns away what couldn't have happened.
//
//   start    anything else to put in the note, such as the scramble
//   problem  what's wrong with a finished game, or nothing if it's fine. It gets what the
//            game sent, the note, and how many ms the site saw go by.

import { countTurns, isTurns, scramble, solves } from './cube.js';

const SLACK = 2000; // ms, for a slow connection

const CUBE = {
  fastest: 5000, // ms. The world record with a real cube is around 3 seconds.
  turn: 50, //      ms for each turn, on average
};

/** The numbers here come from addWall and update in Paper Dive's game.js. */
const DIVE = {
  speed: 340, //  straight down, the fastest it goes
  first: 452, //  how far down it is once it's past the first obstacle
  apart: (seconds) => 220 - 50 * Math.min(seconds / 100, 1), // the closest obstacles get
  most: 400, //   by here the gaps are about as wide as the plane
};

export function mostCleared(ms) {
  const seconds = ms / 1000;
  return Math.max(0, Math.min(DIVE.most, 1 + Math.floor((DIVE.speed * seconds - DIVE.first) / DIVE.apart(seconds))));
}

export const rules = {
  'rubiks-cube': {
    start: () => ({ scramble: scramble() }),
    problem({ score, turns }, note, took) {
      if (!isTurns(turns) || !solves(note.scramble + turns)) return 'Those turns don’t solve that scramble, so it wasn’t saved.';
      const quickest = Math.max(CUBE.fastest, CUBE.turn * (countTurns(turns) - 1));
      if (score < quickest || score > took + SLACK) return 'That time isn’t possible, so it wasn’t saved.';
    },
  },
  'paper-dive': {
    problem({ score }, note, took) {
      if (score > mostCleared(took + SLACK)) return 'That score isn’t possible, so it wasn’t saved.';
    },
  },
};
