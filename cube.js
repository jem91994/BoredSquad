// Scrambling a Rubik's Cube, and checking that some turns really solve it.
//
// The cube is 54 stickers, each with a spot from (-1,-1,-1) to (1,1,1) and the way it faces.
// A turn is three digits, the same as in the game: the axis (0, 1 or 2 for x, y or z), which
// layers move (1, 2 and 4 added up, from the negative side), and how many quarter turns
// counterclockwise, looking from the positive side. "043" is a normal turn of the right face.

import { randomInt } from 'node:crypto';

const ALL = 7; // every layer: turning the whole cube to look at it another way

export function scramble(length = 22) {
  const turns = [];
  let [last, before] = [-1, -1];
  while (turns.length < length) {
    const face = randomInt(6);
    const axis = face >> 1;
    // Not the same face twice, or the same two opposite faces over and over.
    if (face === last || (axis === last >> 1 && axis === before >> 1)) continue;
    [before, last] = [last, face];
    turns.push(`${axis}${face % 2 ? 4 : 1}${1 + randomInt(3)}`);
  }
  return turns.join('');
}

export const isTurns = (text) => typeof text === 'string' && /^([012][1-7][123])+$/.test(text);

const split = (text) => text.match(/.../g);

/** How many turns that is, without the ones that only turn the whole cube. */
export const countTurns = (text) => split(text).filter((turn) => Number(turn[1]) !== ALL).length;

/** One quarter turn counterclockwise about an axis. */
function quarter(point, axis) {
  const [b, c] = [(axis + 1) % 3, (axis + 2) % 3];
  [point[b], point[c]] = [-point[c], point[b]];
}

export function solves(text) {
  const stickers = [];
  for (const axis of [0, 1, 2]) {
    for (const side of [-1, 1]) {
      for (let i = 0; i < 9; i++) {
        const facing = [0, 0, 0];
        facing[axis] = side;
        const spot = [...facing];
        spot[(axis + 1) % 3] = (i % 3) - 1;
        spot[(axis + 2) % 3] = Math.floor(i / 3) - 1;
        stickers.push({ spot, facing, colour: `${axis}${side}` });
      }
    }
  }
  for (const [axis, layers, times] of split(text).map((turn) => [...turn].map(Number))) {
    for (const { spot, facing } of stickers) {
      if (!((layers >> (spot[axis] + 1)) & 1)) continue;
      for (let i = 0; i < times; i++) {
        quarter(spot, axis);
        quarter(facing, axis);
      }
    }
  }
  const colours = new Map(); // which colour each side shows
  return stickers.every(({ facing, colour }) => {
    const side = facing.map((n) => n + 0).join();
    if (!colours.has(side)) colours.set(side, colour);
    return colours.get(side) === colour;
  });
}
